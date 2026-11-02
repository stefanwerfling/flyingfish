//! The napi addon surface (own-nftables-lib epic, M5) — same JS API the `netfilternft` addon
//! exposed (`applyRouter`, `routeReplaceV6`, `routeDelV6`), now backed by our own netlink
//! library (`router` + `socket`) instead of rustables. Gated behind the `napi` feature so the
//! pure modules stay testable without the Node runtime.

use crate::{pmtu, radv, router, socket};
use napi_derive::napi;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use netlink_packet_core::{NetlinkMessage, NetlinkPayload, NLM_F_REQUEST};
use netlink_packet_route::address::{AddressAttribute, AddressFlag};
use netlink_packet_route::link::LinkAttribute;
use netlink_packet_route::neighbour::{NeighbourAddress, NeighbourAttribute};
use netlink_packet_route::route::{RouteAddress, RouteAttribute, RouteMessage};
use netlink_packet_route::{AddressFamily, RouteNetlinkMessage};
use std::error::Error;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

/// One LAN interface + its own NAT settings (JS: `{ name, nat44, ipv6Mode }`).
#[napi(object)]
pub struct LanNat {
    pub name: String,
    pub nat44: bool,
    /// `off` | `nat66` | `pd-server`. JS name: `ipv6Mode`.
    pub ipv6_mode: String,
}

/// One inbound rule (port forward / firewall pinhole).
#[napi(object)]
pub struct PortForward {
    pub proto: String,
    pub family: String,
    pub wan_port: u32,
    pub wan_port_end: u32,
    pub target_type: String,
    pub host: String,
    pub host_port: u32,
    /// JS name: `inInterface`.
    pub in_interface: String,
}

/// Write a sysctl value under /proc/sys (`/`-separated path).
fn set_sysctl(path_suffix: &str, value: &str) -> std::io::Result<()> {
    std::fs::write(format!("/proc/sys/{}", path_suffix), value)
}

/// Apply the router's nftables ruleset + forwarding sysctls to the host. Requires
/// CAP_NET_ADMIN + the host network namespace.
#[napi]
pub fn apply_router(
    wan_interface: String,
    lans: Vec<LanNat>,
    forward: bool,
    forwards: Vec<PortForward>,
) -> napi::Result<()> {
    // Only ENSURE forwarding is on when routing; never write "0" (would break Docker's
    // published-port return path). Best-effort — /proc/sys may be read-only.
    if forward {
        let _ = set_sysctl("net/ipv4/ip_forward", "1");
        if lans.iter().any(|lan| lan.ipv6_mode != "off") {
            let _ = set_sysctl("net/ipv6/conf/all/forwarding", "1");
        }
    }

    let rlans: Vec<router::LanNat> = lans
        .into_iter()
        .map(|l| router::LanNat { name: l.name, nat44: l.nat44, ipv6_mode: l.ipv6_mode })
        .collect();
    let rfwds: Vec<router::PortForward> = forwards
        .into_iter()
        .map(|f| router::PortForward {
            proto: f.proto,
            family: f.family,
            wan_port: f.wan_port as u16,
            wan_port_end: f.wan_port_end as u16,
            target_type: f.target_type,
            host: f.host,
            host_port: f.host_port as u16,
            in_interface: f.in_interface,
        })
        .collect();

    let existing = socket::list_tables().map_err(|e| napi::Error::from_reason(e.to_string()))?;
    let batch = router::build_router_batch(&wan_interface, &rlans, forward, &rfwds, &existing)
        .map_err(napi::Error::from_reason)?;
    socket::apply(&batch).map_err(|e| napi::Error::from_reason(e.to_string()))
}

/// Probe the real WAN path MTU (Pi-router WAN MTU fix) — the native replacement for a
/// `ping -M do` shell-out. Sends DF ICMP echoes of decreasing size to the first reachable
/// `targets` anchor and binary-searches the largest that still replies. Returns the detected
/// MTU, or 0 when inconclusive (no anchor answers / CAP_NET_RAW missing) so the caller leaves
/// the link untouched. Needs CAP_NET_RAW (Docker's default cap set) to open the ICMP socket.
/// @param targets - IPv4 anchor addresses to probe, in order
/// @param lo - search floor (clamped to the 1280 IPv6 minimum)
/// @param hi - search ceiling (clamped to 1500)
/// @param timeoutMs - per-reply wait in milliseconds
#[napi]
pub fn probe_path_mtu(targets: Vec<String>, lo: u32, hi: u32, timeout_ms: u32) -> u32 {
    let addrs: Vec<Ipv4Addr> = targets.iter().filter_map(|t| t.parse().ok()).collect();
    if addrs.is_empty() {
        return 0;
    }

    let timeout = Duration::from_millis(u64::from(timeout_ms.max(1)));

    // A socket/probe failure is reported as 0 (unknown) — never an exception; the WAN MTU is
    // best-effort and must never break the reconcile loop.
    pmtu::probe(&addrs, lo as u16, hi as u16, timeout).unwrap_or(0) as u32
}

// ---------------------------------------------------------------------------------------
// IPv6 route management (delegated-PD routes) over rtnetlink — ported unchanged from the
// netfilternft addon. Typed args, no shell.
// ---------------------------------------------------------------------------------------

fn run_route<F>(fut: F) -> napi::Result<()>
where
    F: std::future::Future<Output = Result<(), Box<dyn Error>>>,
{
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| napi::Error::from_reason(error.to_string()))?;
    runtime.block_on(fut).map_err(|error| napi::Error::from_reason(error.to_string()))
}

async fn if_index(handle: &rtnetlink::Handle, dev: &str) -> Result<u32, Box<dyn Error>> {
    use futures::TryStreamExt;
    let mut links = handle.link().get().match_name(dev.to_string()).execute();
    match links.try_next().await? {
        Some(link) => Ok(link.header.index),
        None => Err(format!("interface not found: {dev}").into()),
    }
}

async fn route6_replace(dest: Ipv6Addr, prefix_len: u8, via: Ipv6Addr, dev: &str) -> Result<(), Box<dyn Error>> {
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    handle
        .route()
        .add()
        .v6()
        .destination_prefix(dest, prefix_len)
        .gateway(via)
        .output_interface(index)
        .replace()
        .execute()
        .await?;
    Ok(())
}

async fn route6_del(dest: Ipv6Addr, prefix_len: u8, dev: &str) -> Result<(), Box<dyn Error>> {
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    let message = handle
        .route()
        .add()
        .v6()
        .destination_prefix(dest, prefix_len)
        .output_interface(index)
        .message_mut()
        .clone();
    handle.route().del(message).execute().await?;
    Ok(())
}

/// Install (replace) a route to a delegated IPv6 prefix via the downstream router's
/// link-local next-hop.
#[napi]
pub fn route_replace_v6(dest: String, prefix_len: u8, via: String, dev: String) -> napi::Result<()> {
    let destination: Ipv6Addr =
        dest.parse().map_err(|_| napi::Error::from_reason(format!("invalid dest: {dest}")))?;
    let gateway: Ipv6Addr =
        via.parse().map_err(|_| napi::Error::from_reason(format!("invalid via: {via}")))?;
    run_route(route6_replace(destination, prefix_len, gateway, &dev))
}

/// Delete a previously installed delegated-prefix route.
#[napi]
pub fn route_del_v6(dest: String, prefix_len: u8, dev: String) -> napi::Result<()> {
    let destination: Ipv6Addr =
        dest.parse().map_err(|_| napi::Error::from_reason(format!("invalid dest: {dest}")))?;
    run_route(route6_del(destination, prefix_len, &dev))
}

// ---------------------------------------------------------------------------------------
// Link + address management over rtnetlink — the native replacement for the `ip link` /
// `ip addr` shell-outs the hostagent used (Pi-router epic; same no-shell-out principle as
// the nftables library). Typed args, no subprocess, no stdout parsing.
// ---------------------------------------------------------------------------------------

/// Block on an rtnetlink future returning a value (the value-returning sibling of `run_route`).
fn run_route_t<T, F>(fut: F) -> napi::Result<T>
where
    F: std::future::Future<Output = Result<T, Box<dyn Error>>>,
{
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| napi::Error::from_reason(error.to_string()))?;
    runtime.block_on(fut).map_err(|error| napi::Error::from_reason(error.to_string()))
}

/// The positive errno carried by a netlink error (0 for non-netlink errors) — used to treat
/// benign races as success (EEXIST on add, EADDRNOTAVAIL/ENODEV on delete).
fn netlink_errno(err: &rtnetlink::Error) -> i32 {
    match err {
        rtnetlink::Error::NetlinkError(msg) => -msg.raw_code(),
        _ => 0,
    }
}

async fn link_set_mtu_impl(dev: &str, mtu: u32) -> Result<(), Box<dyn Error>> {
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    handle.link().set(index).mtu(mtu).execute().await?;
    Ok(())
}

async fn link_set_up_impl(dev: &str) -> Result<(), Box<dyn Error>> {
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    handle.link().set(index).up().execute().await?;
    Ok(())
}

async fn link_get_mtu_impl(dev: &str) -> Result<u32, Box<dyn Error>> {
    use futures::TryStreamExt;
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let mut links = handle.link().get().match_name(dev.to_string()).execute();
    if let Some(link) = links.try_next().await? {
        for attr in link.attributes {
            if let LinkAttribute::Mtu(mtu) = attr {
                return Ok(mtu);
            }
        }
    }
    Ok(0)
}

async fn addr_add_impl(dev: &str, ip: IpAddr, prefix_len: u8, replace: bool) -> Result<(), Box<dyn Error>> {
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    let mut req = handle.address().add(index, ip, prefix_len);
    if replace {
        req = req.replace();
    }
    match req.execute().await {
        Ok(()) => Ok(()),
        // EEXIST (17): the address is already present → idempotent success.
        Err(error) if netlink_errno(&error) == 17 => Ok(()),
        Err(error) => Err(error.into()),
    }
}

async fn addr_del_impl(dev: &str, ip: IpAddr, prefix_len: u8) -> Result<(), Box<dyn Error>> {
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    // Build the AddressMessage via the add builder, then delete it (same idiom as route del).
    let mut req = handle.address().add(index, ip, prefix_len);
    let message = req.message_mut().clone();
    match handle.address().del(message).execute().await {
        Ok(()) => Ok(()),
        // EADDRNOTAVAIL (99) / ENODEV (19) / ESRCH (3): already gone → idempotent success.
        Err(error) if matches!(netlink_errno(&error), 99 | 19 | 3) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

async fn addr_list_impl(dev: &str) -> Result<Vec<AddrInfo>, Box<dyn Error>> {
    use futures::TryStreamExt;
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;
    let mut stream = handle.address().get().set_link_index_filter(index).execute();
    let mut out = Vec::new();

    while let Some(msg) = stream.try_next().await? {
        let prefix_len = msg.header.prefix_len;
        let mut address: Option<IpAddr> = None;
        let mut preferred: Option<u32> = None;
        let mut flagged_deprecated = false;

        for attr in &msg.attributes {
            match attr {
                AddressAttribute::Address(ip) => address = Some(*ip),
                AddressAttribute::CacheInfo(ci) => preferred = Some(ci.ifa_preferred),
                AddressAttribute::Flags(flags) => {
                    flagged_deprecated = flags.contains(&AddressFlag::Deprecated);
                }
                _ => {}
            }
        }

        if let Some(ip) = address {
            out.push(AddrInfo {
                address: ip.to_string(),
                prefix_len: u32::from(prefix_len),
                family: if ip.is_ipv6() { "inet6".to_string() } else { "inet".to_string() },
                // Deprecated = the IFA_F_DEPRECATED flag OR a zero preferred lifetime (the
                // kernel's two ways of saying "this prefix is no longer preferred").
                deprecated: flagged_deprecated || preferred == Some(0),
            });
        }
    }

    Ok(out)
}

/// One address on an interface (JS: `{ address, prefixLen, family, deprecated }`).
#[napi(object)]
pub struct AddrInfo {
    pub address: String,
    pub prefix_len: u32,
    /// `inet` (IPv4) or `inet6` (IPv6).
    pub family: String,
    /// The address is deprecated (IFA_F_DEPRECATED / preferred_lft 0) — a black-holed prefix.
    pub deprecated: bool,
}

/// Set a link's MTU (native `ip link set dev <dev> mtu <mtu>`).
#[napi]
pub fn link_set_mtu(dev: String, mtu: u32) -> napi::Result<()> {
    run_route(link_set_mtu_impl(&dev, mtu))
}

/// Bring a link up (native `ip link set dev <dev> up`).
#[napi]
pub fn link_set_up(dev: String) -> napi::Result<()> {
    run_route(link_set_up_impl(&dev))
}

/// The link's current MTU, or 0 if the interface is not found (native `ip link show`).
#[napi]
pub fn link_get_mtu(dev: String) -> napi::Result<u32> {
    run_route_t(link_get_mtu_impl(&dev))
}

/// Add an IPv4/IPv6 address to an interface, idempotently (EEXIST = success). `replace`
/// updates an existing address instead of failing. Native `ip addr add`.
#[napi]
pub fn addr_add(dev: String, address: String, prefix_len: u8, replace: bool) -> napi::Result<()> {
    let ip: IpAddr =
        address.parse().map_err(|_| napi::Error::from_reason(format!("invalid address: {address}")))?;
    run_route(addr_add_impl(&dev, ip, prefix_len, replace))
}

/// Delete an address from an interface, idempotently (already-gone = success). Native
/// `ip addr del`.
#[napi]
pub fn addr_del(dev: String, address: String, prefix_len: u8) -> napi::Result<()> {
    let ip: IpAddr =
        address.parse().map_err(|_| napi::Error::from_reason(format!("invalid address: {address}")))?;
    run_route(addr_del_impl(&dev, ip, prefix_len))
}

/// List an interface's addresses (native `ip addr show dev <dev>`), with the deprecated flag
/// so callers can GC black-holed prefixes.
#[napi]
pub fn addr_list(dev: String) -> napi::Result<Vec<AddrInfo>> {
    run_route_t(addr_list_impl(&dev))
}

/// This node's default-route facts (JS: `{ network, gateway, interface, hostip, gatewaymac }`).
#[napi(object)]
pub struct HostRouteInfo {
    /// The probed destination (the default-route marker, e.g. `1.0.0.0`).
    pub network: String,
    pub gateway: String,
    pub interface: String,
    /// The source address the kernel would use toward the gateway (route PrefSource).
    pub hostip: String,
    /// The gateway's MAC from the neighbour table (lowercase `aa:bb:..`), or empty.
    pub gatewaymac: String,
}

/// Format 6 bytes as a lowercase `aa:bb:cc:dd:ee:ff` MAC.
fn format_mac(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
}

async fn host_route_probe_impl() -> Result<Option<HostRouteInfo>, Box<dyn Error>> {
    use futures::{StreamExt, TryStreamExt};
    let (connection, mut handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);

    // A true `ip route get 1.0.0.0`: a NON-dump RTM_GETROUTE, so the kernel resolves the FIB
    // (gateway, output interface AND the source address it would pick) — which rtnetlink's
    // high-level route().get() cannot express (it always dumps).
    let dest = Ipv4Addr::new(1, 0, 0, 0);
    let mut message = RouteMessage::default();
    message.header.address_family = AddressFamily::Inet;
    message.header.destination_prefix_length = 32;
    message.attributes.push(RouteAttribute::Destination(RouteAddress::Inet(dest)));

    let mut request = NetlinkMessage::from(RouteNetlinkMessage::GetRoute(message));
    request.header.flags = NLM_F_REQUEST;

    let mut gateway: Option<IpAddr> = None;
    let mut oif: Option<u32> = None;
    let mut hostip: Option<IpAddr> = None;

    if let Some(packet) = handle.request(request)?.next().await {
        match packet.payload {
            NetlinkPayload::InnerMessage(RouteNetlinkMessage::NewRoute(route)) => {
                for attr in route.attributes {
                    match attr {
                        RouteAttribute::Gateway(RouteAddress::Inet(ip)) => gateway = Some(IpAddr::V4(ip)),
                        RouteAttribute::PrefSource(RouteAddress::Inet(ip)) => hostip = Some(IpAddr::V4(ip)),
                        RouteAttribute::Oif(index) => oif = Some(index),
                        _ => {}
                    }
                }
            }
            NetlinkPayload::Error(err) => return Err(Box::new(err.to_io())),
            _ => {}
        }
    }

    let (gateway, oif) = match (gateway, oif) {
        (Some(g), Some(o)) => (g, o),
        // No default route resolved (e.g. attach mode with no gateway) → nothing to report.
        _ => return Ok(None),
    };

    // Output-interface index → name.
    let mut interface = String::new();
    let mut links = handle.link().get().match_index(oif).execute();
    if let Some(link) = links.try_next().await? {
        for attr in link.attributes {
            if let LinkAttribute::IfName(name) = attr {
                interface = name;
                break;
            }
        }
    }

    // Gateway MAC from the neighbour (ARP/ND) table: dump and match the destination.
    let mut gatewaymac = String::new();
    let mut neighbours = handle.neighbours().get().execute();
    while let Some(neigh) = neighbours.try_next().await? {
        let mut dst: Option<IpAddr> = None;
        let mut lladdr: Option<Vec<u8>> = None;

        for attr in &neigh.attributes {
            match attr {
                NeighbourAttribute::Destination(NeighbourAddress::Inet(ip)) => dst = Some(IpAddr::V4(*ip)),
                NeighbourAttribute::Destination(NeighbourAddress::Inet6(ip)) => dst = Some(IpAddr::V6(*ip)),
                NeighbourAttribute::LinkLocalAddress(bytes) => lladdr = Some(bytes.clone()),
                _ => {}
            }
        }

        if dst == Some(gateway) {
            if let Some(bytes) = lladdr {
                if bytes.len() == 6 {
                    gatewaymac = format_mac(&bytes);
                }
            }
            break;
        }
    }

    Ok(Some(HostRouteInfo {
        network: dest.to_string(),
        gateway: gateway.to_string(),
        interface,
        hostip: hostip.map(|ip| ip.to_string()).unwrap_or_default(),
        gatewaymac,
    }))
}

/// Probe this node's default-route facts via a real FIB lookup + neighbour table — the
/// native replacement for `ip route get 1` + `ip neigh show <gw>`. Returns null when no
/// default route is resolvable.
#[napi]
pub fn host_route_probe() -> napi::Result<Option<HostRouteInfo>> {
    run_route_t(host_route_probe_impl())
}

/// One neighbour-table entry on an interface (JS: `{ address, lladdr }`).
#[napi(object)]
pub struct NeighInfo {
    /// The neighbour's IP (the next-hop candidate).
    pub address: String,
    /// The neighbour's link-layer (MAC) address, lowercase `aa:bb:..` (empty if none).
    pub lladdr: String,
}

async fn neigh_list_impl(dev: &str) -> Result<Vec<NeighInfo>, Box<dyn Error>> {
    use futures::TryStreamExt;
    let (connection, handle, _) = rtnetlink::new_connection()?;
    tokio::spawn(connection);
    let index = if_index(&handle, dev).await?;

    let mut stream = handle.neighbours().get().execute();
    let mut out = Vec::new();

    while let Some(neigh) = stream.try_next().await? {
        // The neighbour message's interface index lives in the header; skip other links.
        if neigh.header.ifindex != index {
            continue;
        }

        let mut address: Option<IpAddr> = None;
        let mut lladdr = String::new();

        for attr in &neigh.attributes {
            match attr {
                NeighbourAttribute::Destination(NeighbourAddress::Inet(ip)) => address = Some(IpAddr::V4(*ip)),
                NeighbourAttribute::Destination(NeighbourAddress::Inet6(ip)) => address = Some(IpAddr::V6(*ip)),
                NeighbourAttribute::LinkLocalAddress(bytes) if bytes.len() == 6 => lladdr = format_mac(bytes),
                _ => {}
            }
        }

        if let Some(ip) = address {
            out.push(NeighInfo {address: ip.to_string(), lladdr});
        }
    }

    Ok(out)
}

/// List an interface's neighbour (ARP/ND) table entries — the native replacement for
/// `ip neigh show dev <dev>`. Used to resolve a downstream router's link-local next-hop by
/// its MAC (DHCPv6-PD routing).
#[napi]
pub fn neigh_list(dev: String) -> napi::Result<Vec<NeighInfo>> {
    run_route_t(neigh_list_impl(&dev))
}

// ---------------------------------------------------------------------------------------
// Native IPv6 Router Advertisement sender — takes RA over from dnsmasq so FlyingFish owns
// the NAT66 timing (see `radv`). One background sender per LAN interface, tracked here.
// ---------------------------------------------------------------------------------------

/// The per-interface running RA senders.
static RA_SENDERS: OnceLock<Mutex<HashMap<String, radv::RaSender>>> = OnceLock::new();

fn ra_registry() -> &'static Mutex<HashMap<String, radv::RaSender>> {
    RA_SENDERS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Parse an `aa:bb:cc:dd:ee:ff` MAC into 6 bytes (all-zero on a malformed part → the RA just
/// omits the source-link-layer option).
fn parse_mac(mac: &str) -> [u8; 6] {
    let mut out = [0u8; 6];
    for (i, part) in mac.split(':').enumerate().take(6) {
        out[i] = u8::from_str_radix(part, 16).unwrap_or(0);
    }
    out
}

/// Start (or restart) the native RA sender on `iface`, advertising `prefix`/`prefixLen` every
/// `intervalSec` seconds. `routerLifetime` MUST exceed the prefix preferred/valid lifetimes
/// (enforced in the addon) so a downstream host's default route never expires before its
/// address. Replaces dnsmasq's RA — only one sender per link.
/// @param iface - the LAN interface
/// @param prefix - the advertised /64 prefix (network address)
/// @param prefixLen - the prefix length (normally 64)
/// @param routerLifetime - router lifetime in seconds
/// @param prefixValid - prefix valid lifetime in seconds
/// @param prefixPreferred - prefix preferred lifetime in seconds
/// @param mtu - link MTU to advertise (0 = omit)
/// @param sourceMac - the router's MAC on this interface (empty = omit the option)
/// @param intervalSec - the unsolicited re-advertise period in seconds
#[napi]
#[allow(clippy::too_many_arguments)]
pub fn ra_start(
    iface: String,
    prefix: String,
    prefix_len: u8,
    router_lifetime: u32,
    prefix_valid: u32,
    prefix_preferred: u32,
    mtu: u32,
    source_mac: String,
    other_config: bool,
    interval_sec: u32,
) -> napi::Result<()> {
    let parsed: Ipv6Addr =
        prefix.parse().map_err(|_| napi::Error::from_reason(format!("invalid prefix: {prefix}")))?;

    // Mask off the host bits so a gateway address (e.g. fd00:50::1/64) becomes the network
    // the PIO must advertise (fd00:50::). Clamp the prefix length to a sane IPv6 range.
    let plen = prefix_len.min(128);
    let bits = u128::from_be_bytes(parsed.octets());
    let mask = if plen == 0 { 0 } else { u128::MAX << (128 - u32::from(plen)) };
    let prefix6 = Ipv6Addr::from((bits & mask).to_be_bytes());

    let config = radv::RaConfig {
        prefix: prefix6,
        prefix_len: plen,
        router_lifetime: router_lifetime.min(u32::from(u16::MAX)) as u16,
        prefix_valid,
        prefix_preferred,
        mtu,
        source_mac: parse_mac(&source_mac),
        other_config,
    };

    let sender = radv::RaSender::start(&iface, config, Duration::from_secs(u64::from(interval_sec.max(1))))
        .map_err(|error| napi::Error::from_reason(error.to_string()))?;

    // Swap in the new sender, stopping any previous one for this interface OUTSIDE the lock
    // (its stop() joins a thread, which could take up to one interval).
    let previous = {
        let mut map = ra_registry().lock().map_err(|_| napi::Error::from_reason("RA registry poisoned"))?;
        map.insert(iface, sender)
    };
    drop(previous);

    Ok(())
}

/// Stop the native RA sender on `iface` (no-op if none). Hands RA back / silences the link.
/// @param iface - the LAN interface
#[napi]
pub fn ra_stop(iface: String) -> napi::Result<()> {
    let previous = {
        let mut map = ra_registry().lock().map_err(|_| napi::Error::from_reason("RA registry poisoned"))?;
        map.remove(&iface)
    };
    drop(previous);

    Ok(())
}

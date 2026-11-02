//! The napi addon surface (own-nftables-lib epic, M5) — same JS API the `netfilternft` addon
//! exposed (`applyRouter`, `routeReplaceV6`, `routeDelV6`), now backed by our own netlink
//! library (`router` + `socket`) instead of rustables. Gated behind the `napi` feature so the
//! pure modules stay testable without the Node runtime.

use crate::{pmtu, router, socket};
use napi_derive::napi;
use std::error::Error;
use std::net::{Ipv4Addr, Ipv6Addr};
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

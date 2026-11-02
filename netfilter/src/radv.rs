//! Native IPv6 Router Advertisement sender (Pi-router epic — NAT66 RA stability). Builds and
//! periodically multicasts ICMPv6 RAs on a LAN interface (and answers Router Solicitations),
//! taking RA over from dnsmasq so FlyingFish controls the timing precisely.
//!
//! The recurring NAT66 failure is downstream IPv6 going dead intermittently: a host derives
//! its address lifetime from the prefix option and its default route from the RA router
//! lifetime, so if the router lifetime expires (or RAs stop) while the address persists, the
//! host keeps a usable-looking address but no route. Owning the RA lets us keep the router
//! lifetime strictly GREATER than the prefix lifetime and re-advertise frequently.
//!
//! This module is PURE (packet construction + the lifetime invariant); the socket/timer glue
//! lives in the napi layer. Unit-tested without any network.

use std::io;
use std::mem::size_of;
use std::net::Ipv6Addr;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

/// ICMPv6 type: Router Advertisement.
pub const ND_ROUTER_ADVERT: u8 = 134;
/// ICMPv6 type: Router Solicitation.
pub const ND_ROUTER_SOLICIT: u8 = 133;

/// ND option: Source Link-Layer Address.
const OPT_SOURCE_LL_ADDR: u8 = 1;
/// ND option: Prefix Information.
const OPT_PREFIX_INFO: u8 = 3;
/// ND option: MTU.
const OPT_MTU: u8 = 5;

/// PIO flag: on-link.
const PREFIX_FLAG_ONLINK: u8 = 0x80;
/// PIO flag: autonomous address configuration (SLAAC).
const PREFIX_FLAG_AUTO: u8 = 0x40;

/// The inputs for one Router Advertisement.
#[derive(Clone)]
pub struct RaConfig {
    /// The advertised /64 prefix (its network address).
    pub prefix: Ipv6Addr,
    /// The prefix length (normally 64 for SLAAC).
    pub prefix_len: u8,
    /// Router lifetime (s) — how long this router is a default route. MUST be > the prefix
    /// preferred/valid lifetime so a downstream host's route never expires before its address
    /// (the NAT66 "IPv6 up, no route" fix). 0 would mean "not a default router".
    pub router_lifetime: u16,
    /// Prefix valid lifetime (s) — how long the derived address stays valid.
    pub prefix_valid: u32,
    /// Prefix preferred lifetime (s) — how long it stays preferred (<= valid).
    pub prefix_preferred: u32,
    /// The link MTU to advertise (0 = omit the MTU option).
    pub mtu: u32,
    /// The router's source link-layer (MAC) address (6 bytes; all-zero = omit the option).
    pub source_mac: [u8; 6],
    /// Set the RA "Other configuration" (O) flag — tells downstream it should use DHCPv6 for
    /// non-address config. Set for pd-server LANs so a downstream router keeps requesting its
    /// delegated prefix (IA_PD) via DHCPv6; off for plain nat66 SLAAC.
    pub other_config: bool,
}

/// RA flag: Other configuration (DHCPv6 for non-address info).
const RA_FLAG_OTHER: u8 = 0x40;

/// Whether the RA config satisfies the one invariant that keeps downstream IPv6 alive: the
/// router lifetime must strictly outlive the prefix's preferred/valid lifetimes (so the host's
/// default route never expires before its address). Returns a human-readable reason when
/// violated, or None when safe. Mirrors `checkRaLifetimeInvariant` on the config side. Pure.
pub fn check_ra_lifetime(config: &RaConfig) -> Option<String> {
    if config.router_lifetime == 0 {
        return Some("router lifetime is 0 (host would install no default route)".to_string());
    }
    let rl = u32::from(config.router_lifetime);
    if rl <= config.prefix_preferred || rl <= config.prefix_valid {
        return Some(format!(
            "router lifetime {rl}s must exceed the prefix preferred ({}s) and valid ({}s) lifetimes",
            config.prefix_preferred, config.prefix_valid
        ));
    }
    None
}

/// Build the ICMPv6 Router Advertisement message body (type 134) for `config`: the RA header
/// + a Prefix Information option, plus optional Source-LL-Address and MTU options. The
/// checksum field is left ZERO — ICMPv6 checksum covers the IPv6 pseudo-header, so the kernel
/// fills it in on send for a raw ICMPv6 socket. Pure.
pub fn build_ra(config: &RaConfig) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(64);

    // --- RA header (RFC 4861 §4.2) ---
    pkt.push(ND_ROUTER_ADVERT); // type
    pkt.push(0); // code
    pkt.extend_from_slice(&[0, 0]); // checksum (kernel fills in)
    pkt.push(64); // cur hop limit
    // flags: M=0 (addresses via SLAAC/PIO); O set for pd-server so downstream still DHCPv6-PDs.
    pkt.push(if config.other_config { RA_FLAG_OTHER } else { 0 });
    pkt.extend_from_slice(&config.router_lifetime.to_be_bytes()); // router lifetime
    pkt.extend_from_slice(&0u32.to_be_bytes()); // reachable time (0 = unspecified)
    pkt.extend_from_slice(&0u32.to_be_bytes()); // retrans timer (0 = unspecified)

    // --- Source Link-Layer Address option (RFC 4861 §4.6.1) ---
    if config.source_mac != [0u8; 6] {
        pkt.push(OPT_SOURCE_LL_ADDR);
        pkt.push(1); // length in units of 8 bytes (2 header + 6 mac = 8)
        pkt.extend_from_slice(&config.source_mac);
    }

    // --- MTU option (RFC 4861 §4.6.4) ---
    if config.mtu > 0 {
        pkt.push(OPT_MTU);
        pkt.push(1); // length (8 bytes)
        pkt.extend_from_slice(&[0, 0]); // reserved
        pkt.extend_from_slice(&config.mtu.to_be_bytes());
    }

    // --- Prefix Information option (RFC 4861 §4.6.2) ---
    pkt.push(OPT_PREFIX_INFO);
    pkt.push(4); // length (32 bytes = 4 units)
    pkt.push(config.prefix_len);
    pkt.push(PREFIX_FLAG_ONLINK | PREFIX_FLAG_AUTO); // L + A
    pkt.extend_from_slice(&config.prefix_valid.to_be_bytes());
    pkt.extend_from_slice(&config.prefix_preferred.to_be_bytes());
    pkt.extend_from_slice(&0u32.to_be_bytes()); // reserved2
    pkt.extend_from_slice(&config.prefix.octets()); // the prefix (16 bytes)

    pkt
}

/// `IPPROTO_ICMPV6` (not always exported by the libc crate under this name).
const IPPROTO_ICMPV6: libc::c_int = 58;
/// `ICMP6_FILTER` socket option (linux/icmpv6.h).
const ICMP6_FILTER: libc::c_int = 1;

/// Open a raw ICMPv6 socket bound to `iface`, hop-limit 255 (required for ND), receiving ONLY
/// Router Solicitations (so the thread wakes to answer them). Returns the fd + the interface
/// index (for the link-scoped multicast destination).
fn open_ra_socket(iface: &str, rcv_timeout: Duration) -> io::Result<(OwnedFd, u32)> {
    let cstr = std::ffi::CString::new(iface).map_err(|_| io::Error::other("bad interface name"))?;
    let ifindex = unsafe { libc::if_nametoindex(cstr.as_ptr()) };
    if ifindex == 0 {
        return Err(io::Error::last_os_error());
    }

    let raw = unsafe { libc::socket(libc::AF_INET6, libc::SOCK_RAW, IPPROTO_ICMPV6) };
    if raw < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fresh owned fd from socket().
    let fd = unsafe { OwnedFd::from_raw_fd(raw) };

    let set = |level: libc::c_int, opt: libc::c_int, val: &[u8]| -> io::Result<()> {
        let rc = unsafe {
            libc::setsockopt(fd.as_raw_fd(), level, opt, val.as_ptr() as *const libc::c_void, val.len() as libc::socklen_t)
        };
        if rc < 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    };

    // Neighbour Discovery requires hop limit 255 on both multicast and unicast sends. These
    // are IPv6-level options (IPPROTO_IPV6), NOT ICMPv6-level — using the wrong level gives
    // ENOPROTOOPT.
    let hops: libc::c_int = 255;
    set(libc::IPPROTO_IPV6, libc::IPV6_MULTICAST_HOPS, &hops.to_ne_bytes())?;
    set(libc::IPPROTO_IPV6, libc::IPV6_UNICAST_HOPS, &hops.to_ne_bytes())?;
    // Bind to the LAN NIC so RAs egress exactly it.
    set(libc::SOL_SOCKET, libc::SO_BINDTODEVICE, cstr.as_bytes_with_nul())?;

    // ICMP6_FILTER: block everything, then pass only Router Solicitation (type 133) — we send
    // RAs, we only want to RECEIVE RS. Filter is 8 u32 words; a set bit = blocked.
    let mut filt = [0xffff_ffffu32; 8];
    let t = ND_ROUTER_SOLICIT as usize;
    filt[t >> 5] &= !(1u32 << (t & 31));
    let filt_bytes: Vec<u8> = filt.iter().flat_map(|w| w.to_ne_bytes()).collect();
    set(IPPROTO_ICMPV6, ICMP6_FILTER, &filt_bytes)?;

    // Wake the send loop at least every interval to re-advertise (and to notice `stop`).
    let tv = libc::timeval {
        tv_sec: rcv_timeout.as_secs().max(1) as libc::time_t,
        tv_usec: 0,
    };
    let tv_bytes = unsafe {
        std::slice::from_raw_parts(&tv as *const _ as *const u8, size_of::<libc::timeval>())
    };
    set(libc::SOL_SOCKET, libc::SO_RCVTIMEO, tv_bytes)?;

    Ok((fd, ifindex))
}

/// Send one RA to the all-nodes multicast address (ff02::1) on the socket's bound link.
fn send_ra(fd: &OwnedFd, ifindex: u32, packet: &[u8]) -> io::Result<()> {
    let mut addr: libc::sockaddr_in6 = unsafe { std::mem::zeroed() };
    addr.sin6_family = libc::AF_INET6 as libc::sa_family_t;
    addr.sin6_scope_id = ifindex; // link-scoped multicast needs the outgoing ifindex
    // ff02::1 (all-nodes).
    addr.sin6_addr.s6_addr = Ipv6Addr::new(0xff02, 0, 0, 0, 0, 0, 0, 1).octets();

    let sent = unsafe {
        libc::sendto(
            fd.as_raw_fd(),
            packet.as_ptr() as *const libc::c_void,
            packet.len(),
            0,
            &addr as *const _ as *const libc::sockaddr,
            size_of::<libc::sockaddr_in6>() as libc::socklen_t,
        )
    };
    if sent < 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

/// A running Router Advertisement sender for one interface: a background thread multicasts the
/// RA every `interval` and immediately re-sends on each received Router Solicitation, until
/// stopped. Takes RA over from dnsmasq so FlyingFish owns the timing (NAT66 stability).
pub struct RaSender {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl RaSender {
    /// Start advertising `config` on `iface` every `interval` (and on each RS). The RA lifetime
    /// invariant ({@link check_ra_lifetime}) is enforced first — a bad config is rejected rather
    /// than advertised, since a wrong lifetime is exactly what black-holes downstream IPv6.
    /// @param iface - the LAN interface
    /// @param config - the RA parameters
    /// @param interval - the unsolicited re-advertise period
    pub fn start(iface: &str, config: RaConfig, interval: Duration) -> io::Result<Self> {
        if let Some(reason) = check_ra_lifetime(&config) {
            return Err(io::Error::other(format!("unsafe RA config: {reason}")));
        }

        let (fd, ifindex) = open_ra_socket(iface, interval)?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);

        let handle = std::thread::spawn(move || {
            let packet = build_ra(&config);
            let mut buf = [0u8; 1500];

            while !stop_thread.load(Ordering::Relaxed) {
                // Unsolicited (periodic) advertisement — best-effort.
                let _ = send_ra(&fd, ifindex, &packet);

                // Block up to `interval` for a Router Solicitation; a returned packet means an
                // RS arrived → loop re-sends immediately (solicited RA). A timeout (recv < 0)
                // just falls through to the next periodic send. Either way we check `stop`.
                let _ = unsafe {
                    libc::recv(fd.as_raw_fd(), buf.as_mut_ptr() as *mut libc::c_void, buf.len(), 0)
                };
            }
        });

        Ok(Self {stop, handle: Some(handle)})
    }

    /// Stop advertising: signal the thread and join it (it wakes within one interval).
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for RaSender {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> RaConfig {
        RaConfig {
            prefix: "fd00:50::".parse().unwrap(),
            prefix_len: 64,
            router_lifetime: 9000,
            prefix_valid: 7200,
            prefix_preferred: 3600,
            mtu: 1492,
            source_mac: [0x00, 0x11, 0x6b, 0x65, 0xfa, 0x05],
            other_config: false,
        }
    }

    #[test]
    fn other_config_flag_toggles_the_o_bit() {
        let mut c = cfg();
        assert_eq!(build_ra(&c)[5] & RA_FLAG_OTHER, 0);
        c.other_config = true;
        assert_eq!(build_ra(&c)[5] & RA_FLAG_OTHER, RA_FLAG_OTHER);
    }

    #[test]
    fn invariant_accepts_router_lifetime_above_prefix() {
        assert!(check_ra_lifetime(&cfg()).is_none());
    }

    #[test]
    fn invariant_rejects_router_lifetime_not_above_prefix() {
        let mut c = cfg();
        c.router_lifetime = 3600; // == preferred → the exact NAT66 black-hole
        assert!(check_ra_lifetime(&c).is_some());
        c.router_lifetime = 0;
        assert!(check_ra_lifetime(&c).is_some());
    }

    #[test]
    fn ra_packet_has_header_and_prefix_option() {
        let pkt = build_ra(&cfg());
        // type 134, code 0, zero checksum
        assert_eq!(pkt[0], ND_ROUTER_ADVERT);
        assert_eq!(pkt[1], 0);
        assert_eq!(&pkt[2..4], &[0, 0]);
        // router lifetime at bytes 6..8
        assert_eq!(u16::from_be_bytes([pkt[6], pkt[7]]), 9000);
        // with a MAC + MTU + PIO: 16 (header) + 8 (src-ll) + 8 (mtu) + 32 (pio) = 64
        assert_eq!(pkt.len(), 64);
        // the PIO is the last option: type 3, len 4, prefix_len 64, flags L|A
        let pio = &pkt[32..];
        assert_eq!(pio[0], OPT_PREFIX_INFO);
        assert_eq!(pio[1], 4);
        assert_eq!(pio[2], 64);
        assert_eq!(pio[3], PREFIX_FLAG_ONLINK | PREFIX_FLAG_AUTO);
        // the prefix itself is the last 16 bytes
        assert_eq!(&pio[16..32], &"fd00:50::".parse::<Ipv6Addr>().unwrap().octets());
    }

    #[test]
    fn ra_omits_optional_options_when_unset() {
        let mut c = cfg();
        c.mtu = 0;
        c.source_mac = [0u8; 6];
        let pkt = build_ra(&c);
        // 16 (header) + 32 (pio) = 48, no src-ll / mtu options
        assert_eq!(pkt.len(), 48);
        assert_eq!(pkt[16], OPT_PREFIX_INFO);
    }
}

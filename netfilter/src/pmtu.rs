//! Native path-MTU probe (Pi-router epic — WAN MTU fix). Replaces the `iputils-ping -M do`
//! shell-out with a self-contained ICMP prober so the hostagent image needs no `ping`
//! binary and no subprocess.
//!
//! It opens an ICMP socket with `IP_MTU_DISCOVER = IP_PMTUDISC_DO` (sets the IPv4 DF bit so
//! the kernel never fragments and oversized packets are dropped en route) and binary-searches
//! the largest echo that still elicits a reply — that size is the path MTU. It depends only
//! on echo replies from the anchor, NOT on `fragmentation needed` ICMP coming back (which is
//! unreliable on consumer PPPoE), so it works exactly where PMTUD alone fails.
//!
//! Needs `CAP_NET_RAW` (present in Docker's default capability set) to open the ICMP socket;
//! without it the socket fails and the caller gets 0 (= "unknown", leave the link untouched).
//! The pure parts (`checksum`, `echo_packet`, `max_passing`) carry no I/O and are unit-tested.

use std::io;
use std::mem::size_of;
use std::net::Ipv4Addr;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::time::{Duration, Instant};

/// IPv4 (20) + ICMP (8) header overhead: a DF ping whose ICMP data is `d` bytes is an
/// `d + 28`-byte packet, so an MTU of `m` is probed with `m - 28` data bytes.
pub const IP_ICMP_OVERHEAD: u16 = 28;

/// The IPv6 minimum link MTU (RFC 8200) — the search floor / smallest sane MTU.
pub const MTU_MIN: u16 = 1280;

/// Standard Ethernet MTU — the search ceiling.
pub const MTU_MAX: u16 = 1500;

const IPPROTO_ICMP: libc::c_int = 1;
const ICMP_ECHO: u8 = 8;
const ICMP_ECHOREPLY: u8 = 0;
// linux/in.h — set the don't-fragment policy on an IPv4 socket.
const IP_MTU_DISCOVER: libc::c_int = 10;
const IP_PMTUDISC_DO: libc::c_int = 2;

/// The RFC 1071 Internet checksum over `data` (one's-complement sum of 16-bit words). Pure.
pub fn checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    let mut chunks = data.chunks_exact(2);

    for pair in &mut chunks {
        sum += u32::from(u16::from_be_bytes([pair[0], pair[1]]));
    }

    if let [last] = chunks.remainder() {
        sum += u32::from(u16::from_be_bytes([*last, 0]));
    }

    while (sum >> 16) != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }

    !(sum as u16)
}

/// Build an ICMP Echo Request (type 8): 8-byte header (type, code, checksum, id, seq) + a
/// `data_len`-byte zero payload, with the checksum filled in. Pure. (On a `SOCK_DGRAM` ICMP
/// socket the kernel rewrites id + checksum, but seq is preserved for reply matching.)
pub fn echo_packet(id: u16, seq: u16, data_len: usize) -> Vec<u8> {
    let mut pkt = vec![0u8; 8 + data_len];
    pkt[0] = ICMP_ECHO;
    pkt[1] = 0; // code
    pkt[4..6].copy_from_slice(&id.to_be_bytes());
    pkt[6..8].copy_from_slice(&seq.to_be_bytes());
    let sum = checksum(&pkt);
    pkt[2..4].copy_from_slice(&sum.to_be_bytes());
    pkt
}

/// Binary-search the largest value in `[lo, hi]` for which `probe` is true, assuming `probe`
/// is monotonic (if `m` fails, every larger value fails too — true of path-MTU fit). Returns
/// 0 when even `lo` fails: the probe is inconclusive (anchor down / ICMP filtered), so the
/// caller must NOT shrink the link on a guess. Pure (the probe does any I/O). Unit-tested.
pub fn max_passing(mut probe: impl FnMut(u16) -> bool, lo: u16, hi: u16) -> u16 {
    if lo > hi || !probe(lo) {
        return 0;
    }

    let (mut low, mut high) = (lo, hi);

    while low < high {
        // Bias the midpoint up so the loop converges on the largest passing value.
        let mid = low + (high - low + 1) / 2;

        if probe(mid) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }

    low
}

/// An ICMP socket with the DF bit forced on (for path-MTU probing).
struct IcmpSocket {
    fd: OwnedFd,
    timeout: Duration,
}

impl IcmpSocket {
    /// Open a `SOCK_DGRAM`/`IPPROTO_ICMP` socket (needs CAP_NET_RAW), force DF via
    /// `IP_MTU_DISCOVER = DO`, and set the per-recv timeout.
    fn open(timeout: Duration) -> io::Result<Self> {
        let raw = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM, IPPROTO_ICMP) };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `raw` is a fresh, owned fd from socket().
        let fd = unsafe { OwnedFd::from_raw_fd(raw) };

        let discover: libc::c_int = IP_PMTUDISC_DO;
        let rc = unsafe {
            libc::setsockopt(
                fd.as_raw_fd(),
                libc::IPPROTO_IP,
                IP_MTU_DISCOVER,
                &discover as *const _ as *const libc::c_void,
                size_of::<libc::c_int>() as libc::socklen_t,
            )
        };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }

        Ok(Self { fd, timeout })
    }

    /// Set the socket's receive timeout to `dur` (clamped to >= 1ms so it never blocks forever).
    fn set_rcvtimeo(&self, dur: Duration) -> io::Result<()> {
        let dur = dur.max(Duration::from_millis(1));
        let tv = libc::timeval {
            tv_sec: dur.as_secs() as libc::time_t,
            tv_usec: libc::suseconds_t::from(dur.subsec_micros() as i32),
        };
        let rc = unsafe {
            libc::setsockopt(
                self.fd.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_RCVTIMEO,
                &tv as *const _ as *const libc::c_void,
                size_of::<libc::timeval>() as libc::socklen_t,
            )
        };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Send a DF echo of MTU size `mtu` to `dst` (seq = mtu, so the reply is self-identifying)
    /// and return true iff a matching echo reply arrives before the timeout. A send error
    /// (e.g. EMSGSIZE when the LOCAL link is already smaller than `mtu`) counts as "does not
    /// fit" (false), which is correct for the search.
    fn fits(&self, dst: Ipv4Addr, mtu: u16) -> bool {
        let data_len = mtu.saturating_sub(IP_ICMP_OVERHEAD) as usize;
        let pkt = echo_packet(0, mtu, data_len);

        let mut addr: libc::sockaddr_in = unsafe { std::mem::zeroed() };
        addr.sin_family = libc::AF_INET as libc::sa_family_t;
        addr.sin_addr.s_addr = u32::from_ne_bytes(dst.octets());

        let sent = unsafe {
            libc::sendto(
                self.fd.as_raw_fd(),
                pkt.as_ptr() as *const libc::c_void,
                pkt.len(),
                0,
                &addr as *const _ as *const libc::sockaddr,
                size_of::<libc::sockaddr_in>() as libc::socklen_t,
            )
        };
        if sent < 0 {
            return false;
        }

        // Read replies until one matches our seq (= mtu) or the overall deadline passes. A
        // stray/late reply from a previous probe is skipped rather than mis-counted.
        let deadline = Instant::now() + self.timeout;
        let mut buf = [0u8; 2048];

        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() || self.set_rcvtimeo(remaining).is_err() {
                return false;
            }

            let n = unsafe {
                libc::recv(self.fd.as_raw_fd(), buf.as_mut_ptr() as *mut libc::c_void, buf.len(), 0)
            };
            if n < 8 {
                // timeout / error / runt — no (matching) reply arrived.
                return false;
            }

            let n = n as usize;
            // SOCK_DGRAM ICMP delivers the ICMP message (no IP header): type at [0], seq at [6..8].
            if buf[0] == ICMP_ECHOREPLY && u16::from_be_bytes([buf[6], buf[7]]) == mtu {
                let _ = n;
                return true;
            }
            // else: a reply for a different probe — keep waiting within the deadline.
        }
    }
}

/// Probe the path MTU to the first reachable anchor in `targets` (IPv4), binary-searching
/// `[lo, hi]` (clamped to `[MTU_MIN, MTU_MAX]`). Returns the detected MTU, or 0 when no anchor
/// replies at the floor (inconclusive — the caller leaves the link untouched). Opens one
/// shared ICMP socket for all probes.
pub fn probe(targets: &[Ipv4Addr], lo: u16, hi: u16, timeout: Duration) -> io::Result<u16> {
    let lo = lo.max(MTU_MIN);
    let hi = hi.min(MTU_MAX);
    if lo > hi {
        return Ok(0);
    }

    let sock = IcmpSocket::open(timeout)?;

    for &dst in targets {
        // A target is usable only if it answers at the floor size; otherwise it is down or
        // filters ICMP — move on. On the first usable one, binary-search up to `hi`.
        if sock.fits(dst, lo) {
            return Ok(max_passing(|mtu| sock.fits(dst, mtu), lo, hi));
        }
    }

    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksum_matches_a_known_icmp_echo() {
        // type=8 code=0 cksum=0 id=0 seq=1, no data → the one's-complement checksum.
        let pkt = [0x08u8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01];
        // sum of 0x0800 + 0x0001 = 0x0801 → ~0x0801 = 0xf7fe.
        assert_eq!(checksum(&pkt), 0xf7fe);
    }

    #[test]
    fn echo_packet_has_header_seq_and_valid_checksum() {
        let pkt = echo_packet(0, 1492, 1464);
        assert_eq!(pkt.len(), 1472); // 8 header + 1464 data
        assert_eq!(pkt[0], ICMP_ECHO);
        assert_eq!(u16::from_be_bytes([pkt[6], pkt[7]]), 1492);
        // A packet with a correct checksum sums (incl. the checksum field) to 0x0000/0xffff.
        assert_eq!(checksum(&pkt), 0);
    }

    #[test]
    fn max_passing_finds_the_boundary() {
        // Path fits up to 1492.
        assert_eq!(max_passing(|m| m <= 1492, 1280, 1500), 1492);
        // Everything up to the ceiling fits.
        assert_eq!(max_passing(|m| m <= 1500, 1280, 1500), 1500);
        // Even the floor fits only.
        assert_eq!(max_passing(|m| m <= 1280, 1280, 1500), 1280);
    }

    #[test]
    fn max_passing_returns_zero_when_floor_fails() {
        // Anchor unreachable → every probe false → inconclusive.
        assert_eq!(max_passing(|_| false, 1280, 1500), 0);
    }
}

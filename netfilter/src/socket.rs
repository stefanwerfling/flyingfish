//! Netlink socket for the nftables subsystem (own-nftables-lib epic, M2).
//!
//! Opens an `AF_NETLINK`/`NETLINK_NETFILTER` socket, sends a {@link crate::netlink::Batch}
//! to the kernel, and reads the ACK: the kernel replies with an `NLMSG_ERROR` whose
//! `error` field is 0 on success or `-errno` on failure (the batch is applied atomically).
//! Requires `CAP_NET_ADMIN` in the target network namespace.

use crate::netlink::{
    align4, nft_msg_type, MsgWriter, NFGENMSG_LEN, NFTA_TABLE_NAME, NFT_MSG_GETTABLE,
    NFT_MSG_NEWTABLE, NLA_HDRLEN, NLMSG_DONE, NLMSG_ERROR, NLMSG_HDRLEN, NLM_F_DUMP, NLM_F_REQUEST,
};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

/// `NETLINK_NETFILTER` protocol number (linux/netlink.h). Defined locally so we don't rely
/// on it being re-exported by the libc crate.
const NETLINK_NETFILTER: libc::c_int = 12;

/// An open netlink socket to the kernel's netfilter subsystem.
pub struct NlSocket {
    fd: OwnedFd,
}

impl NlSocket {
    /// Open + bind the socket (kernel assigns the port id).
    pub fn open() -> io::Result<Self> {
        let raw = unsafe { libc::socket(libc::AF_NETLINK, libc::SOCK_RAW, NETLINK_NETFILTER) };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `raw` is a fresh, owned fd returned by socket().
        let fd = unsafe { OwnedFd::from_raw_fd(raw) };

        let mut addr: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
        addr.nl_family = libc::AF_NETLINK as libc::sa_family_t;
        let rc = unsafe {
            libc::bind(
                fd.as_raw_fd(),
                &addr as *const _ as *const libc::sockaddr,
                std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t,
            )
        };
        if rc < 0 {
            return Err(io::Error::last_os_error());
        }

        Ok(Self { fd })
    }

    /// Send the batch bytes to the kernel (destination port id 0 = kernel).
    pub fn send_batch(&self, bytes: &[u8]) -> io::Result<()> {
        let mut addr: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
        addr.nl_family = libc::AF_NETLINK as libc::sa_family_t;
        let sent = unsafe {
            libc::sendto(
                self.fd.as_raw_fd(),
                bytes.as_ptr() as *const libc::c_void,
                bytes.len(),
                0,
                &addr as *const _ as *const libc::sockaddr,
                std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t,
            )
        };
        if sent < 0 {
            return Err(io::Error::last_os_error());
        }
        if sent as usize != bytes.len() {
            return Err(io::Error::new(io::ErrorKind::Other, "short netlink send"));
        }
        Ok(())
    }

    /// Read the kernel's reply and surface the transaction result. Returns `Ok(())` when the
    /// first `NLMSG_ERROR` carries `error == 0` (the ACK), or the kernel error otherwise.
    pub fn recv_ack(&self) -> io::Result<()> {
        let mut buf = [0u8; 16384];
        loop {
            let got = unsafe {
                libc::recv(
                    self.fd.as_raw_fd(),
                    buf.as_mut_ptr() as *mut libc::c_void,
                    buf.len(),
                    0,
                )
            };
            if got < 0 {
                return Err(io::Error::last_os_error());
            }
            let got = got as usize;

            let mut off = 0usize;
            while off + NLMSG_HDRLEN <= got {
                let len = u32::from_ne_bytes(buf[off..off + 4].try_into().unwrap()) as usize;
                let mtype = u16::from_ne_bytes(buf[off + 4..off + 6].try_into().unwrap());
                if len < NLMSG_HDRLEN || off + len > got {
                    break;
                }
                if mtype == NLMSG_ERROR {
                    // struct nlmsgerr { s32 error; struct nlmsghdr msg; } follows the header.
                    let error = i32::from_ne_bytes(buf[off + NLMSG_HDRLEN..off + NLMSG_HDRLEN + 4].try_into().unwrap());
                    if error == 0 {
                        return Ok(());
                    }
                    return Err(io::Error::from_raw_os_error(-error));
                }
                off += align4(len);
            }
            // No NLMSG_ERROR in this datagram (e.g. only non-terminal replies) — read more.
        }
    }
}

impl NlSocket {
    /// Read a dump response (a series of NEWTABLE messages terminated by `NLMSG_DONE`) and
    /// return each table's `(family, name)`.
    fn recv_table_dump(&self) -> io::Result<Vec<(u8, String)>> {
        let mut out = Vec::new();
        let mut buf = [0u8; 65536];
        loop {
            let got = unsafe {
                libc::recv(self.fd.as_raw_fd(), buf.as_mut_ptr() as *mut libc::c_void, buf.len(), 0)
            };
            if got < 0 {
                return Err(io::Error::last_os_error());
            }
            let got = got as usize;

            let mut off = 0usize;
            while off + NLMSG_HDRLEN <= got {
                let len = u32::from_ne_bytes(buf[off..off + 4].try_into().unwrap()) as usize;
                let mtype = u16::from_ne_bytes(buf[off + 4..off + 6].try_into().unwrap());
                if len < NLMSG_HDRLEN || off + len > got {
                    break;
                }
                if mtype == NLMSG_DONE {
                    return Ok(out);
                }
                if mtype == NLMSG_ERROR {
                    let error = i32::from_ne_bytes(buf[off + NLMSG_HDRLEN..off + NLMSG_HDRLEN + 4].try_into().unwrap());
                    if error != 0 {
                        return Err(io::Error::from_raw_os_error(-error));
                    }
                }
                if mtype == nft_msg_type(NFT_MSG_NEWTABLE) {
                    let family = buf[off + NLMSG_HDRLEN];
                    if let Some(name) = table_name(&buf[off + NLMSG_HDRLEN + NFGENMSG_LEN..off + len]) {
                        out.push((family, name));
                    }
                }
                off += align4(len);
            }
        }
    }
}

/// Scan an attribute stream for `NFTA_TABLE_NAME` and return it (trailing NUL stripped).
fn table_name(mut a: &[u8]) -> Option<String> {
    while a.len() >= NLA_HDRLEN {
        let len = u16::from_ne_bytes(a[0..2].try_into().unwrap()) as usize;
        let atype = u16::from_ne_bytes(a[2..4].try_into().unwrap());
        if len < NLA_HDRLEN || len > a.len() {
            break;
        }
        if atype == NFTA_TABLE_NAME {
            let mut v = a[NLA_HDRLEN..len].to_vec();
            if v.last() == Some(&0) {
                v.pop();
            }
            return String::from_utf8(v).ok();
        }
        a = &a[align4(len).min(a.len())..];
    }
    None
}

/// Convenience: open a socket, send the batch, and wait for the kernel's ACK.
pub fn apply(batch_bytes: &[u8]) -> io::Result<()> {
    let sock = NlSocket::open()?;
    sock.send_batch(batch_bytes)?;
    sock.recv_ack()
}

/// List all nftables tables as `(family, name)` (a `GETTABLE` dump across all families).
pub fn list_tables() -> io::Result<Vec<(u8, String)>> {
    let mut req = Vec::new();
    // family 0 (unspec) = every family; res_id 0.
    MsgWriter::begin(&mut req, nft_msg_type(NFT_MSG_GETTABLE), NLM_F_REQUEST | NLM_F_DUMP, 1, 0, 0)
        .finish();
    let sock = NlSocket::open()?;
    sock.send_batch(&req)?;
    sock.recv_table_dump()
}

//! The ABI-critical netlink / nftables framing (own-nftables-lib epic, M1).
//!
//! Encodes `nlmsghdr` + `nfgenmsg` + `nlattr` (4-byte aligned) and the NFNL batch
//! transaction. Reference: linux/netlink.h, linux/netfilter/nfnetlink.h,
//! linux/netfilter/nf_tables.h. Netlink *headers* are HOST byte order; the nfgenmsg
//! `res_id` and nftables integer attributes are NETWORK (big) endian.

/// Netlink / attribute payloads are padded to a 4-byte boundary.
pub const ALIGNTO: usize = 4;

/// Round `n` up to the next multiple of {@link ALIGNTO}.
pub const fn align4(n: usize) -> usize {
    (n + ALIGNTO - 1) & !(ALIGNTO - 1)
}

/// `struct nlmsghdr` is 16 bytes; `struct nfgenmsg` is 4; an `nlattr` header is 4.
pub const NLMSG_HDRLEN: usize = 16;
pub const NFGENMSG_LEN: usize = 4;
pub const NLA_HDRLEN: usize = 4;

// ---- netlink message flags -------------------------------------------------------------

pub const NLM_F_REQUEST: u16 = 0x1;
pub const NLM_F_ACK: u16 = 0x4;
pub const NLM_F_CREATE: u16 = 0x400;
pub const NLM_F_EXCL: u16 = 0x200;
pub const NLM_F_APPEND: u16 = 0x800;
/// `NLM_F_DUMP` = `NLM_F_ROOT | NLM_F_MATCH` (0x100 | 0x200) — request a full table list.
pub const NLM_F_DUMP: u16 = 0x300;

/// `NLMSG_ERROR` message type — the kernel's ACK / error reply.
pub const NLMSG_ERROR: u16 = 2;
/// `NLMSG_DONE` — terminates a dump (multi-part) response.
pub const NLMSG_DONE: u16 = 3;

// ---- nfnetlink subsystems / batch ------------------------------------------------------

pub const NFNL_SUBSYS_NFTABLES: u16 = 10;
pub const NFNL_MSG_BATCH_BEGIN: u16 = 16;
pub const NFNL_MSG_BATCH_END: u16 = 17;

/// `NFNETLINK_V0` — the nfgenmsg version byte.
pub const NFNETLINK_V0: u8 = 0;

// ---- nf_tables message types (enum nf_tables_msg_types) --------------------------------

pub const NFT_MSG_NEWTABLE: u16 = 0;
pub const NFT_MSG_GETTABLE: u16 = 1;
pub const NFT_MSG_DELTABLE: u16 = 2;
pub const NFT_MSG_NEWCHAIN: u16 = 3;
pub const NFT_MSG_NEWRULE: u16 = 6;

/// Full `nlmsg_type` for an nftables object message: subsystem in the high byte.
pub const fn nft_msg_type(msg: u16) -> u16 {
    (NFNL_SUBSYS_NFTABLES << 8) | msg
}

// ---- nfproto families (nfgenmsg.nfgen_family) ------------------------------------------

pub const NFPROTO_INET: u8 = 1;
pub const NFPROTO_IPV4: u8 = 2;
pub const NFPROTO_IPV6: u8 = 10;

// ---- attribute type flags --------------------------------------------------------------

pub const NLA_F_NESTED: u16 = 0x8000;
pub const NLA_F_NET_BYTEORDER: u16 = 0x4000;

// ---- table attributes (enum nft_table_attributes) --------------------------------------

pub const NFTA_TABLE_NAME: u16 = 1;
pub const NFTA_TABLE_FLAGS: u16 = 2;

/// Append one attribute (TLV) with 4-byte padding to `buf`. `nla_len` counts the header +
/// payload but not the padding (host byte order). Set {@link NLA_F_NESTED} in `atype` for a
/// nested attribute.
pub fn push_attr(buf: &mut Vec<u8>, atype: u16, payload: &[u8]) {
    let len = NLA_HDRLEN + payload.len();
    buf.extend_from_slice(&(len as u16).to_ne_bytes());
    buf.extend_from_slice(&atype.to_ne_bytes());
    buf.extend_from_slice(payload);
    for _ in 0..(align4(len) - len) {
        buf.push(0);
    }
}

/// A standalone attribute buffer — used to build nested attribute payloads (expression
/// data, chain hooks, the rule expression list) before wrapping them in a parent attribute.
#[derive(Default)]
pub struct Attrs {
    buf: Vec<u8>,
}

impl Attrs {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    /// Raw attribute with a byte payload.
    pub fn raw(&mut self, atype: u16, payload: &[u8]) -> &mut Self {
        push_attr(&mut self.buf, atype, payload);
        self
    }

    /// Big-endian u32 attribute (nftables integer attributes are network order).
    pub fn be32(&mut self, atype: u16, value: u32) -> &mut Self {
        self.raw(atype, &value.to_be_bytes())
    }

    /// NUL-terminated string attribute.
    pub fn str(&mut self, atype: u16, value: &str) -> &mut Self {
        let mut p = value.as_bytes().to_vec();
        p.push(0);
        self.raw(atype, &p)
    }

    /// Nested attribute (sets {@link NLA_F_NESTED}).
    pub fn nested(&mut self, atype: u16, inner: &Attrs) -> &mut Self {
        self.raw(atype | NLA_F_NESTED, &inner.buf)
    }

    pub fn bytes(&self) -> &[u8] {
        &self.buf
    }
}

/// Writes one netlink message (nlmsghdr + nfgenmsg + attributes) into a shared buffer,
/// back-patching `nlmsg_len` on {@link finish}. All multi-message content is naturally
/// 4-aligned (nfgenmsg is 4, every attribute is padded), so concatenated messages need no
/// extra inter-message padding.
pub struct MsgWriter<'a> {
    buf: &'a mut Vec<u8>,
    start: usize,
}

impl<'a> MsgWriter<'a> {
    /// Start a message: reserve the nlmsghdr (len back-patched later) and write the
    /// nfgenmsg (`family`, version V0, `res_id` big-endian).
    pub fn begin(
        buf: &'a mut Vec<u8>,
        msg_type: u16,
        flags: u16,
        seq: u32,
        family: u8,
        res_id: u16,
    ) -> Self {
        let start = buf.len();
        // struct nlmsghdr { u32 len; u16 type; u16 flags; u32 seq; u32 pid; } — host order.
        buf.extend_from_slice(&0u32.to_ne_bytes()); // len placeholder
        buf.extend_from_slice(&msg_type.to_ne_bytes());
        buf.extend_from_slice(&flags.to_ne_bytes());
        buf.extend_from_slice(&seq.to_ne_bytes());
        buf.extend_from_slice(&0u32.to_ne_bytes()); // pid 0 = kernel assigns
        // struct nfgenmsg { u8 nfgen_family; u8 version; u16 res_id (BE); }
        buf.push(family);
        buf.push(NFNETLINK_V0);
        buf.extend_from_slice(&res_id.to_be_bytes());
        Self { buf, start }
    }

    /// Append one attribute (TLV) with the given raw payload, padded to 4 bytes.
    pub fn attr(&mut self, atype: u16, payload: &[u8]) {
        push_attr(self.buf, atype, payload);
    }

    /// Append a NUL-terminated string attribute (nftables counts the trailing NUL in
    /// `nla_len`).
    pub fn attr_str(&mut self, atype: u16, value: &str) {
        let mut p = value.as_bytes().to_vec();
        p.push(0);
        self.attr(atype, &p);
    }

    /// Append a big-endian u32 attribute (nftables integer attributes are network order).
    pub fn attr_be32(&mut self, atype: u16, value: u32) {
        self.attr(atype, &value.to_be_bytes());
    }

    /// Back-patch `nlmsg_len` to the bytes written since {@link begin}.
    pub fn finish(self) {
        let len = (self.buf.len() - self.start) as u32;
        self.buf[self.start..self.start + 4].copy_from_slice(&len.to_ne_bytes());
    }
}

/// An nftables transaction: `BATCH_BEGIN` … object messages … `BATCH_END`, sent to the
/// kernel in one `sendmsg`. The kernel applies it atomically (all-or-nothing).
pub struct Batch {
    buf: Vec<u8>,
    seq: u32,
}

impl Batch {
    /// Open a transaction (writes the `BATCH_BEGIN` marker whose `res_id` selects the
    /// nftables subsystem).
    pub fn new() -> Self {
        let mut b = Batch { buf: Vec::new(), seq: 0 };
        let seq = b.next_seq();
        MsgWriter::begin(&mut b.buf, NFNL_MSG_BATCH_BEGIN, NLM_F_REQUEST, seq, 0, NFNL_SUBSYS_NFTABLES)
            .finish();
        b
    }

    fn next_seq(&mut self) -> u32 {
        self.seq += 1;
        self.seq
    }

    /// Add a table (`add = true`) or delete it (`add = false`) in this transaction.
    pub fn table(&mut self, add: bool, family: u8, name: &str) {
        let (msg, flags) = if add {
            (NFT_MSG_NEWTABLE, NLM_F_REQUEST | NLM_F_ACK | NLM_F_CREATE)
        } else {
            (NFT_MSG_DELTABLE, NLM_F_REQUEST | NLM_F_ACK)
        };
        let seq = self.next_seq();
        let mut m = MsgWriter::begin(&mut self.buf, nft_msg_type(msg), flags, seq, family, 0);
        m.attr_str(NFTA_TABLE_NAME, name);
        if add {
            m.attr_be32(NFTA_TABLE_FLAGS, 0);
        }
        m.finish();
    }

    /// Start an nftables object message (NEWCHAIN/NEWRULE/…) in the transaction; the caller
    /// adds attributes on the returned writer and calls `finish()`. `res_id` is 0 for object
    /// messages (the family lives in the nfgenmsg).
    pub fn message(&mut self, msg_type: u16, flags: u16, family: u8) -> MsgWriter<'_> {
        let seq = self.next_seq();
        MsgWriter::begin(&mut self.buf, msg_type, flags, seq, family, 0)
    }

    /// Close the transaction (writes `BATCH_END`) and return the wire bytes.
    pub fn finish(mut self) -> Vec<u8> {
        let seq = self.next_seq();
        MsgWriter::begin(&mut self.buf, NFNL_MSG_BATCH_END, NLM_F_REQUEST, seq, 0, NFNL_SUBSYS_NFTABLES)
            .finish();
        self.buf
    }
}

impl Default for Batch {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Minimal message walker: yields (type, flags, seq, family, res_id, attrs_bytes) per
    /// nlmsg, validating `nlmsg_len` and 4-alignment.
    fn walk(buf: &[u8]) -> Vec<(u16, u16, u32, u8, u16, Vec<u8>)> {
        let mut out = Vec::new();
        let mut off = 0usize;
        while off < buf.len() {
            assert!(off + NLMSG_HDRLEN <= buf.len(), "truncated nlmsghdr");
            let len = u32::from_ne_bytes(buf[off..off + 4].try_into().unwrap()) as usize;
            let mtype = u16::from_ne_bytes(buf[off + 4..off + 6].try_into().unwrap());
            let flags = u16::from_ne_bytes(buf[off + 6..off + 8].try_into().unwrap());
            let seq = u32::from_ne_bytes(buf[off + 8..off + 12].try_into().unwrap());
            assert!(len >= NLMSG_HDRLEN + NFGENMSG_LEN, "nlmsg_len too small: {len}");
            assert!(off + len <= buf.len(), "nlmsg_len overruns buffer");
            let family = buf[off + NLMSG_HDRLEN];
            let res_id = u16::from_be_bytes(
                buf[off + NLMSG_HDRLEN + 2..off + NLMSG_HDRLEN + 4].try_into().unwrap(),
            );
            let attrs = buf[off + NLMSG_HDRLEN + NFGENMSG_LEN..off + len].to_vec();
            out.push((mtype, flags, seq, family, res_id, attrs));
            off += align4(len);
        }
        assert_eq!(off, align4(buf.len()), "trailing bytes after last message");
        out
    }

    fn parse_attrs(mut a: &[u8]) -> Vec<(u16, Vec<u8>)> {
        let mut out = Vec::new();
        while !a.is_empty() {
            assert!(a.len() >= NLA_HDRLEN, "truncated nlattr");
            let len = u16::from_ne_bytes(a[0..2].try_into().unwrap()) as usize;
            let atype = u16::from_ne_bytes(a[2..4].try_into().unwrap());
            assert!(len >= NLA_HDRLEN && len <= a.len(), "bad nla_len {len}");
            out.push((atype, a[NLA_HDRLEN..len].to_vec()));
            a = &a[align4(len).min(a.len())..];
        }
        out
    }

    #[test]
    fn align4_is_correct() {
        assert_eq!(align4(0), 0);
        assert_eq!(align4(1), 4);
        assert_eq!(align4(4), 4);
        assert_eq!(align4(5), 8);
        assert_eq!(align4(20), 20);
    }

    #[test]
    fn batch_structure_begin_table_end() {
        let mut b = Batch::new();
        b.table(true, NFPROTO_INET, "flyingfish-filter");
        let bytes = b.finish();

        let msgs = walk(&bytes);
        assert_eq!(msgs.len(), 3, "begin + 1 table + end");

        assert_eq!(msgs[0].0, NFNL_MSG_BATCH_BEGIN);
        assert_eq!(msgs[0].1, NLM_F_REQUEST);
        assert_eq!(msgs[0].2, 1);
        assert_eq!(msgs[0].4, NFNL_SUBSYS_NFTABLES);

        assert_eq!(msgs[1].0, nft_msg_type(NFT_MSG_NEWTABLE));
        assert_eq!(msgs[1].1, NLM_F_REQUEST | NLM_F_ACK | NLM_F_CREATE);
        assert_eq!(msgs[1].2, 2);
        assert_eq!(msgs[1].3, NFPROTO_INET);
        let attrs = parse_attrs(&msgs[1].5);
        assert_eq!(attrs.len(), 2, "NAME + FLAGS");
        assert_eq!(attrs[0].0, NFTA_TABLE_NAME);
        assert_eq!(attrs[0].1, b"flyingfish-filter\0", "NUL-terminated name");
        assert_eq!(attrs[1].0, NFTA_TABLE_FLAGS);
        assert_eq!(attrs[1].1, 0u32.to_be_bytes(), "flags are big-endian u32");

        assert_eq!(msgs[2].0, NFNL_MSG_BATCH_END);
        assert_eq!(msgs[2].2, 3);
    }

    #[test]
    fn deltable_has_no_flags_attr_and_no_create() {
        let mut b = Batch::new();
        b.table(false, NFPROTO_IPV6, "flyingfish-nat6");
        let bytes = b.finish();
        let msgs = walk(&bytes);
        assert_eq!(msgs[1].0, nft_msg_type(NFT_MSG_DELTABLE));
        assert_eq!(msgs[1].1 & NLM_F_CREATE, 0, "DEL must not set CREATE");
        assert_eq!(msgs[1].1, NLM_F_REQUEST | NLM_F_ACK);
        let attrs = parse_attrs(&msgs[1].5);
        assert_eq!(attrs.len(), 1, "only NAME for a delete");
        assert_eq!(attrs[0].0, NFTA_TABLE_NAME);
        assert_eq!(attrs[0].1, b"flyingfish-nat6\0");
    }

    #[test]
    fn every_message_is_4_aligned_and_len_consistent() {
        let mut b = Batch::new();
        b.table(true, NFPROTO_IPV4, "a");
        b.table(true, NFPROTO_IPV4, "flyingfish-nat4");
        let bytes = b.finish();
        assert_eq!(bytes.len() % 4, 0, "whole batch 4-aligned");
        assert_eq!(walk(&bytes).len(), 4);
    }
}

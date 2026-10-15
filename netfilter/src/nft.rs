//! nftables chains, rules and the expression set FlyingFish's router needs (own-nftables-lib
//! epic, M3). Encodings mirror exactly what `nft --debug=netlink` emits for the same syntax.

use crate::netlink::{
    nft_msg_type, Attrs, Batch, NLM_F_ACK, NLM_F_APPEND, NLM_F_CREATE, NLM_F_REQUEST,
    NFT_MSG_NEWCHAIN, NFT_MSG_NEWRULE,
};

// ---- chain / hook / rule attributes ----------------------------------------------------

const NFTA_CHAIN_TABLE: u16 = 1;
const NFTA_CHAIN_NAME: u16 = 3;
const NFTA_CHAIN_HOOK: u16 = 4;
const NFTA_CHAIN_POLICY: u16 = 5;
const NFTA_CHAIN_TYPE: u16 = 7;

const NFTA_HOOK_HOOKNUM: u16 = 1;
const NFTA_HOOK_PRIORITY: u16 = 2;

const NFTA_RULE_TABLE: u16 = 1;
const NFTA_RULE_CHAIN: u16 = 2;
const NFTA_RULE_EXPRESSIONS: u16 = 4;

// ---- expression envelope + data --------------------------------------------------------

const NFTA_LIST_ELEM: u16 = 1;
const NFTA_EXPR_NAME: u16 = 1;
const NFTA_EXPR_DATA: u16 = 2;
const NFTA_DATA_VALUE: u16 = 1;
const NFTA_DATA_VERDICT: u16 = 2;
const NFTA_VERDICT_CODE: u16 = 1;

// ---- per-expression attributes ---------------------------------------------------------

const NFTA_META_DREG: u16 = 1;
const NFTA_META_KEY: u16 = 2;

const NFTA_CMP_SREG: u16 = 1;
const NFTA_CMP_OP: u16 = 2;
const NFTA_CMP_DATA: u16 = 3;

const NFTA_PAYLOAD_DREG: u16 = 1;
const NFTA_PAYLOAD_BASE: u16 = 2;
const NFTA_PAYLOAD_OFFSET: u16 = 3;
const NFTA_PAYLOAD_LEN: u16 = 4;

const NFTA_BITWISE_SREG: u16 = 1;
const NFTA_BITWISE_DREG: u16 = 2;
const NFTA_BITWISE_LEN: u16 = 3;
const NFTA_BITWISE_MASK: u16 = 4;
const NFTA_BITWISE_XOR: u16 = 5;

const NFTA_CT_DREG: u16 = 1;
const NFTA_CT_KEY: u16 = 2;

const NFTA_IMMEDIATE_DREG: u16 = 1;
const NFTA_IMMEDIATE_DATA: u16 = 2;

const NFTA_NAT_TYPE: u16 = 1;
const NFTA_NAT_FAMILY: u16 = 2;
const NFTA_NAT_REG_ADDR_MIN: u16 = 3;
const NFTA_NAT_REG_PROTO_MIN: u16 = 5;
const NFTA_NAT_FLAGS: u16 = 7;

// rt (routing) — reads a routing attribute (e.g. the per-route TCP MSS) into a register.
const NFTA_RT_DREG: u16 = 1;
const NFTA_RT_KEY: u16 = 2;
const NFT_RT_TCPMSS: u32 = 3;

// byteorder — host↔network conversion of a register value.
const NFTA_BYTEORDER_SREG: u16 = 1;
const NFTA_BYTEORDER_DREG: u16 = 2;
const NFTA_BYTEORDER_OP: u16 = 3;
const NFTA_BYTEORDER_LEN: u16 = 4;
const NFTA_BYTEORDER_SIZE: u16 = 5;
const NFT_BYTEORDER_HTON: u32 = 1;

// exthdr — read/write an IPv6 ext-header or TCP option field (write uses SREG).
const NFTA_EXTHDR_TYPE: u16 = 2;
const NFTA_EXTHDR_OFFSET: u16 = 3;
const NFTA_EXTHDR_LEN: u16 = 4;
const NFTA_EXTHDR_OP: u16 = 6;
const NFTA_EXTHDR_SREG: u16 = 7;
const NFT_EXTHDR_OP_TCPOPT: u32 = 1;
/// TCP option kind MAXSEG (the MSS option).
const TCPOPT_MAXSEG: u32 = 2;

// ---- value enums -----------------------------------------------------------------------

/// Registers (legacy numbering accepted by current kernels). Verdict is register 0.
pub const NFT_REG_VERDICT: u32 = 0;
pub const NFT_REG_1: u32 = 1;
pub const NFT_REG_2: u32 = 2;

/// netfilter hook numbers (enum nf_inet_hooks).
pub const NF_INET_PRE_ROUTING: u32 = 0;
pub const NF_INET_LOCAL_IN: u32 = 1;
pub const NF_INET_FORWARD: u32 = 2;
pub const NF_INET_POST_ROUTING: u32 = 4;

/// Chain base priorities (signed; stored as a two's-complement u32).
pub const NF_IP_PRI_FILTER: i32 = 0;
pub const NF_IP_PRI_MANGLE: i32 = -150;
pub const NF_IP_PRI_NAT_DST: i32 = -100;
pub const NF_IP_PRI_NAT_SRC: i32 = 100;

/// Chain policy / verdict codes.
pub const NF_DROP: u32 = 0;
pub const NF_ACCEPT: u32 = 1;

/// meta keys.
const NFT_META_IIFNAME: u32 = 6;
const NFT_META_OIFNAME: u32 = 7;
const NFT_META_NFPROTO: u32 = 15;
const NFT_META_L4PROTO: u32 = 16;

/// cmp operators.
const NFT_CMP_EQ: u32 = 0;
const NFT_CMP_NEQ: u32 = 1;
const NFT_CMP_LTE: u32 = 3;
const NFT_CMP_GTE: u32 = 5;

/// payload bases.
const NFT_PAYLOAD_NETWORK_HEADER: u32 = 1;
const NFT_PAYLOAD_TRANSPORT_HEADER: u32 = 2;

/// ct keys.
const NFT_CT_STATE: u32 = 0;

/// nat types + flag.
const NFT_NAT_DNAT: u32 = 1;
const NF_NAT_RANGE_PROTO_SPECIFIED: u32 = 2;

/// IP protocol numbers.
pub const IPPROTO_TCP: u8 = 6;
pub const IPPROTO_UDP: u8 = 17;

/// conntrack state bits (ESTABLISHED=2, RELATED=4).
pub const CT_STATE_ESTABLISHED: u32 = 2;
pub const CT_STATE_RELATED: u32 = 4;

/// IFNAMSIZ — interface-name compares are a fixed 16-byte field.
const IFNAMSIZ: usize = 16;

/// A base-chain definition (hook + priority + policy + type). `None` = a regular chain.
pub struct BaseChain {
    pub hooknum: u32,
    pub priority: i32,
    pub policy: u32,
    /// `"filter"` or `"nat"`.
    pub chain_type: &'static str,
}

/// Add (create) a chain to the transaction. Pass `base` for a base chain, `None` for a
/// regular chain.
pub fn add_chain(batch: &mut Batch, family: u8, table: &str, name: &str, base: Option<BaseChain>) {
    let mut m = batch.message(
        nft_msg_type(NFT_MSG_NEWCHAIN),
        NLM_F_REQUEST | NLM_F_ACK | NLM_F_CREATE,
        family,
    );
    m.attr(NFTA_CHAIN_TABLE, nul(table).as_slice());
    m.attr(NFTA_CHAIN_NAME, nul(name).as_slice());
    if let Some(b) = base {
        let mut hook = Attrs::new();
        hook.be32(NFTA_HOOK_HOOKNUM, b.hooknum);
        hook.be32(NFTA_HOOK_PRIORITY, b.priority as u32);
        m.attr(NFTA_CHAIN_HOOK | crate::netlink::NLA_F_NESTED, hook.bytes());
        m.attr(NFTA_CHAIN_POLICY, &b.policy.to_be_bytes());
        m.attr(NFTA_CHAIN_TYPE, nul(b.chain_type).as_slice());
    }
    m.finish();
}

/// Add a rule (its expressions, in order) to a chain, appended at the tail.
pub fn add_rule(batch: &mut Batch, family: u8, table: &str, chain: &str, rule: &Rule) {
    let mut m = batch.message(
        nft_msg_type(NFT_MSG_NEWRULE),
        NLM_F_REQUEST | NLM_F_ACK | NLM_F_CREATE | NLM_F_APPEND,
        family,
    );
    m.attr(NFTA_RULE_TABLE, nul(table).as_slice());
    m.attr(NFTA_RULE_CHAIN, nul(chain).as_slice());
    m.attr(NFTA_RULE_EXPRESSIONS | crate::netlink::NLA_F_NESTED, rule.exprs.bytes());
    m.finish();
}

fn nul(s: &str) -> Vec<u8> {
    let mut v = s.as_bytes().to_vec();
    v.push(0);
    v
}

/// An interface name as the kernel compares it: NUL-padded to IFNAMSIZ (16 bytes).
fn ifname16(name: &str) -> Vec<u8> {
    let mut v = vec![0u8; IFNAMSIZ];
    let b = name.as_bytes();
    let n = b.len().min(IFNAMSIZ);
    v[..n].copy_from_slice(&b[..n]);
    v
}

fn data_value(bytes: &[u8]) -> Attrs {
    let mut a = Attrs::new();
    a.raw(NFTA_DATA_VALUE, bytes);
    a
}

/// A rule under construction: an ordered list of expressions. The convenience methods mirror
/// the `nft` front-end exactly (same loads/compares `nft --debug=netlink` produces).
#[derive(Default)]
pub struct Rule {
    exprs: Attrs,
}

impl Rule {
    pub fn new() -> Self {
        Self { exprs: Attrs::new() }
    }

    /// Append one expression (NFTA_LIST_ELEM { NFTA_EXPR_NAME, NFTA_EXPR_DATA }).
    fn expr(&mut self, name: &str, data: &Attrs) -> &mut Self {
        let mut elem = Attrs::new();
        elem.str(NFTA_EXPR_NAME, name);
        elem.nested(NFTA_EXPR_DATA, data);
        self.exprs.nested(NFTA_LIST_ELEM, &elem);
        self
    }

    fn meta_load(&mut self, key: u32, dreg: u32) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_META_KEY, key).be32(NFTA_META_DREG, dreg);
        self.expr("meta", &d)
    }

    fn cmp(&mut self, sreg: u32, op: u32, value: &[u8]) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_CMP_SREG, sreg).be32(NFTA_CMP_OP, op).nested(NFTA_CMP_DATA, &data_value(value));
        self.expr("cmp", &d)
    }

    fn payload(&mut self, base: u32, offset: u32, len: u32, dreg: u32) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_PAYLOAD_DREG, dreg)
            .be32(NFTA_PAYLOAD_BASE, base)
            .be32(NFTA_PAYLOAD_OFFSET, offset)
            .be32(NFTA_PAYLOAD_LEN, len);
        self.expr("payload", &d)
    }

    // ---- public, apply_router-level combinators ----------------------------------------

    /// `iifname "<name>"`.
    pub fn iifname(&mut self, name: &str) -> &mut Self {
        self.meta_load(NFT_META_IIFNAME, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &ifname16(name))
    }

    /// `oifname "<name>"`.
    pub fn oifname(&mut self, name: &str) -> &mut Self {
        self.meta_load(NFT_META_OIFNAME, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &ifname16(name))
    }

    /// `meta nfproto <ipv4|ipv6>` guard (needed in an inet table before an L3 address match).
    pub fn nfproto(&mut self, family: u8) -> &mut Self {
        self.meta_load(NFT_META_NFPROTO, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &[family])
    }

    /// `meta l4proto <tcp|udp>`.
    pub fn l4proto(&mut self, proto: u8) -> &mut Self {
        self.meta_load(NFT_META_L4PROTO, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &[proto])
    }

    /// `ip daddr <v4>` (preceded by an nfproto ipv4 guard).
    pub fn daddr4(&mut self, addr: std::net::Ipv4Addr) -> &mut Self {
        self.nfproto(crate::netlink::NFPROTO_IPV4);
        self.payload(NFT_PAYLOAD_NETWORK_HEADER, 16, 4, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &addr.octets())
    }

    /// `ip6 daddr <v6>` (preceded by an nfproto ipv6 guard).
    pub fn daddr6(&mut self, addr: std::net::Ipv6Addr) -> &mut Self {
        self.nfproto(crate::netlink::NFPROTO_IPV6);
        self.payload(NFT_PAYLOAD_NETWORK_HEADER, 24, 16, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &addr.octets())
    }

    /// `<tcp|udp> dport <port>` (preceded by an l4proto guard).
    pub fn dport(&mut self, proto: u8, port: u16) -> &mut Self {
        self.l4proto(proto);
        self.payload(NFT_PAYLOAD_TRANSPORT_HEADER, 2, 2, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_EQ, &port.to_be_bytes())
    }

    /// `<tcp|udp> dport <start>-<end>` (inclusive range).
    pub fn dport_range(&mut self, proto: u8, start: u16, end: u16) -> &mut Self {
        self.l4proto(proto);
        self.payload(NFT_PAYLOAD_TRANSPORT_HEADER, 2, 2, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_GTE, &start.to_be_bytes());
        self.payload(NFT_PAYLOAD_TRANSPORT_HEADER, 2, 2, NFT_REG_1);
        self.cmp(NFT_REG_1, NFT_CMP_LTE, &end.to_be_bytes())
    }

    /// `reg1 = (reg1 & mask) ^ xor` over `len` bytes.
    fn bitwise(&mut self, len: u32, mask: &[u8], xor: &[u8]) -> &mut Self {
        let mut bw = Attrs::new();
        bw.be32(NFTA_BITWISE_SREG, NFT_REG_1)
            .be32(NFTA_BITWISE_DREG, NFT_REG_1)
            .be32(NFTA_BITWISE_LEN, len)
            .nested(NFTA_BITWISE_MASK, &data_value(mask))
            .nested(NFTA_BITWISE_XOR, &data_value(xor));
        self.expr("bitwise", &bw)
    }

    /// `ct state <mask>` (e.g. ESTABLISHED|RELATED): load ct state, mask it, require non-zero.
    pub fn ct_state(&mut self, mask: u32) -> &mut Self {
        let mut ct = Attrs::new();
        ct.be32(NFTA_CT_DREG, NFT_REG_1).be32(NFTA_CT_KEY, NFT_CT_STATE);
        self.expr("ct", &ct);
        self.bitwise(4, &mask.to_le_bytes(), &0u32.to_le_bytes());
        self.cmp(NFT_REG_1, NFT_CMP_NEQ, &0u32.to_le_bytes())
    }

    fn immediate_verdict(&mut self, code: u32) -> &mut Self {
        let mut verdict = Attrs::new();
        let mut vc = Attrs::new();
        vc.be32(NFTA_VERDICT_CODE, code);
        verdict.nested(NFTA_DATA_VERDICT, &vc);
        let mut d = Attrs::new();
        d.be32(NFTA_IMMEDIATE_DREG, NFT_REG_VERDICT).nested(NFTA_IMMEDIATE_DATA, &verdict);
        self.expr("immediate", &d)
    }

    fn immediate_value(&mut self, dreg: u32, bytes: &[u8]) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_IMMEDIATE_DREG, dreg).nested(NFTA_IMMEDIATE_DATA, &data_value(bytes));
        self.expr("immediate", &d)
    }

    /// `accept`.
    pub fn accept(&mut self) -> &mut Self {
        self.immediate_verdict(NF_ACCEPT)
    }

    /// `drop`.
    pub fn drop(&mut self) -> &mut Self {
        self.immediate_verdict(NF_DROP)
    }

    /// `masquerade`.
    pub fn masquerade(&mut self) -> &mut Self {
        self.expr("masq", &Attrs::new())
    }

    /// `dnat to <addr>[:<port>]`. `addr_bytes` is 4 (v4) or 16 (v6) network-order bytes;
    /// `port` = Some(p) for a single-port DNAT, None for a portless (range-preserving) DNAT.
    pub fn dnat(&mut self, family: u8, addr_bytes: &[u8], port: Option<u16>) -> &mut Self {
        self.immediate_value(NFT_REG_1, addr_bytes);
        if let Some(p) = port {
            self.immediate_value(NFT_REG_2, &p.to_be_bytes());
        }
        let mut d = Attrs::new();
        d.be32(NFTA_NAT_TYPE, NFT_NAT_DNAT)
            .be32(NFTA_NAT_FAMILY, family as u32)
            .be32(NFTA_NAT_REG_ADDR_MIN, NFT_REG_1);
        if port.is_some() {
            d.be32(NFTA_NAT_REG_PROTO_MIN, NFT_REG_2)
                .be32(NFTA_NAT_FLAGS, NF_NAT_RANGE_PROTO_SPECIFIED);
        }
        self.expr("nat", &d)
    }

    /// `rt <key>` → reg (e.g. the route's TCP MSS).
    fn rt_load(&mut self, key: u32, dreg: u32) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_RT_KEY, key).be32(NFTA_RT_DREG, dreg);
        self.expr("rt", &d)
    }

    /// `reg = hton(reg)` over `len` bytes in `size`-byte elements.
    fn byteorder_hton(&mut self, reg: u32, len: u32, size: u32) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_BYTEORDER_SREG, reg)
            .be32(NFTA_BYTEORDER_DREG, reg)
            .be32(NFTA_BYTEORDER_OP, NFT_BYTEORDER_HTON)
            .be32(NFTA_BYTEORDER_LEN, len)
            .be32(NFTA_BYTEORDER_SIZE, size);
        self.expr("byteorder", &d)
    }

    /// Write `reg` into a TCP option field (`opt_type` kind, `offset`/`len` within it).
    fn exthdr_write_tcpopt(&mut self, sreg: u32, opt_type: u32, offset: u32, len: u32) -> &mut Self {
        let mut d = Attrs::new();
        d.be32(NFTA_EXTHDR_SREG, sreg)
            // NFTA_EXTHDR_TYPE is a u8 (the TCP option kind) — a 4-byte value would be read
            // via nla_get_u8 as its first (zero) byte and land on option "eol" instead.
            .raw(NFTA_EXTHDR_TYPE, &[opt_type as u8])
            .be32(NFTA_EXTHDR_OFFSET, offset)
            .be32(NFTA_EXTHDR_LEN, len)
            .be32(NFTA_EXTHDR_OP, NFT_EXTHDR_OP_TCPOPT);
        self.expr("exthdr", &d)
    }

    /// `tcp flags syn tcp option maxseg size set rt mtu` — clamp the TCP MSS of SYN packets
    /// down to the route's path MTU (the IPv6/IPv4 PMTUD-black-hole fix). The chain's family
    /// decides v4/v6; this is the expression rustables could not build and the whole reason
    /// for this library.
    pub fn mss_clamp(&mut self) -> &mut Self {
        // match TCP, then SYN set
        self.l4proto(IPPROTO_TCP);
        self.payload(NFT_PAYLOAD_TRANSPORT_HEADER, 13, 1, NFT_REG_1); // TCP flags byte
        self.bitwise(1, &[0x02], &[0x00]); // & SYN
        self.cmp(NFT_REG_1, NFT_CMP_NEQ, &[0x00]); // SYN set
        // reg1 = route MSS (host→net), written into the maxseg option value (2b @ offset 2)
        self.rt_load(NFT_RT_TCPMSS, NFT_REG_1);
        self.byteorder_hton(NFT_REG_1, 2, 2);
        self.exthdr_write_tcpopt(NFT_REG_1, TCPOPT_MAXSEG, 2, 2)
    }
}

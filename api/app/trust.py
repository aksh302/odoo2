"""Tamper-evidence layer: canonical hashing, secp256k1 signing, audit hash chain, and JobAnchor.sol client."""
import hashlib
import json
import logging
from typing import Any

from eth_account import Account
from eth_account.messages import encode_defunct
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    AuditLog,
    CHAIN_CONTRACT_ADDRESS,
    CHAIN_ENABLED,
    CHAIN_PRIVATE_KEY,
    CHAIN_RPC_URL,
    DEFAULT_OPERATOR_PRIVKEY,
    Job,
)

logger = logging.getLogger("dharti.trust")

GENESIS_HASH = "0" * 64

JOB_ANCHOR_ABI = [
    {
        "anonymous": False,
        "inputs": [
            {"indexed": True, "internalType": "bytes32", "name": "recordHash", "type": "bytes32"},
            {"indexed": False, "internalType": "uint256", "name": "timestamp", "type": "uint256"},
            {"indexed": True, "internalType": "address", "name": "submitter", "type": "address"},
        ],
        "name": "JobAnchored",
        "type": "event",
    },
    {
        "inputs": [{"internalType": "bytes32", "name": "recordHash", "type": "bytes32"}],
        "name": "anchor",
        "outputs": [],
        "stateMutability": "nonpayable",
        "type": "function",
    },
    {
        "inputs": [{"internalType": "bytes32", "name": "recordHash", "type": "bytes32"}],
        "name": "verify",
        "outputs": [
            {"internalType": "bool", "name": "exists", "type": "bool"},
            {"internalType": "uint256", "name": "timestamp", "type": "uint256"},
        ],
        "stateMutability": "view",
        "type": "function",
    },
]


def canonical_json(data: dict[str, Any]) -> str:
    """Sort keys and strip whitespace so the exact same data always produces the exact same hash."""
    return json.dumps(data, sort_keys=True, separators=(",", ":"), default=str)


def sha256_hex(raw: bytes | str) -> str:
    """Compute a standard 64-char SHA-256 fingerprint for payloads, photos, and audit links."""
    if isinstance(raw, str):
        raw = raw.encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def compute_record_hash(payload: dict[str, Any]) -> str:
    """Hash a job's canonical record so even a 0.1-hour DB edit changes the fingerprint."""
    return sha256_hex(canonical_json(payload))


def sign_hash_secp256k1(record_hash_hex: str, private_key: str | None = None) -> tuple[str, str]:
    """Sign the job hash with the operator's ECDSA key to prove who submitted the closing record."""
    acct = Account.from_key(private_key or DEFAULT_OPERATOR_PRIVKEY)
    msg = encode_defunct(text=record_hash_hex)
    signed = acct.sign_message(msg)
    return signed.signature.hex(), acct.address


def build_job_canonical_payload(job: Job) -> dict[str, Any]:
    """Pick the exact immutable job facts that must never be silently changed after close."""
    return {
        "job_id": str(job.id),
        "booking_id": str(job.booking_id),
        "machine_id": str(job.machine_id),
        "operator_id": str(job.operator_id),
        "start_meter": job.start_meter,
        "end_meter": job.end_meter,
        "polygon": job.polygon,
        "area_acres": job.area_acres,
        "diesel_litres": job.diesel_litres,
        "photo_sha256": job.photo_sha256,
        "farmer_otp_confirmed": job.farmer_otp_confirmed,
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "closed_at": job.closed_at.isoformat() if job.closed_at else None,
    }


def compute_audit_entry_hash(
    prev_hash: str,
    actor: str,
    action: str,
    entity_type: str,
    entity_id: str,
    payload: dict[str, Any],
) -> str:
    """Link each audit row to the previous row's hash so editing any past row breaks the whole chain."""
    body = {
        "prev_hash": prev_hash,
        "actor": actor,
        "action": action,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "payload": payload,
    }
    return sha256_hex(canonical_json(body))


def append_audit_entry(
    db: Session,
    *,
    actor: str,
    action: str,
    entity_type: str,
    entity_id: str,
    payload: dict[str, Any],
) -> AuditLog:
    """Append a tamper-evident event to audit_log (the app DB role can only INSERT, never edit)."""
    last = db.scalar(select(AuditLog).order_by(AuditLog.id.desc()).limit(1))
    prev_hash = last.hash if last else GENESIS_HASH
    entry_hash = compute_audit_entry_hash(prev_hash, actor, action, entity_type, entity_id, payload)
    entry = AuditLog(
        actor=actor,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        payload=payload,
        prev_hash=prev_hash,
        hash=entry_hash,
    )
    db.add(entry)
    db.flush()
    return entry


def verify_audit_chain(db: Session) -> dict[str, Any]:
    """Walk audit_log from row 1 to the end to catch the very first edited or missing link."""
    rows = list(db.scalars(select(AuditLog).order_by(AuditLog.id.asc())).all())
    expected_prev = GENESIS_HASH
    for row in rows:
        if row.prev_hash != expected_prev:
            return {
                "valid": False,
                "checked_count": len(rows),
                "broken_at_id": row.id,
                "reason": f"prev_hash mismatch at row {row.id}: expected {expected_prev}, got {row.prev_hash}",
                "head_hash": rows[-1].hash if rows else None,
            }
        recomputed = compute_audit_entry_hash(
            row.prev_hash, row.actor, row.action, row.entity_type, row.entity_id, row.payload
        )
        if row.hash != recomputed:
            return {
                "valid": False,
                "checked_count": len(rows),
                "broken_at_id": row.id,
                "reason": f"hash mismatch at row {row.id}: stored {row.hash} != recomputed {recomputed}",
                "head_hash": rows[-1].hash if rows else None,
            }
        expected_prev = row.hash

    return {
        "valid": True,
        "checked_count": len(rows),
        "broken_at_id": None,
        "reason": None,
        "head_hash": rows[-1].hash if rows else GENESIS_HASH,
    }


def _hex_to_bytes32(hex_hash: str) -> bytes:
    """Convert a 64-char hex SHA-256 string into raw 32 bytes for Solidity."""
    cleaned = hex_hash.lower().removeprefix("0x")
    if len(cleaned) != 64:
        raise ValueError(f"Expected 64-char SHA-256 hex string, got length {len(cleaned)}")
    return bytes.fromhex(cleaned)


def _get_contract() -> tuple[Any, Any, Any] | None:
    """Connect to the deployed JobAnchor.sol contract when CHAIN_ENABLED=true and RPC is reachable."""
    if not CHAIN_ENABLED or not CHAIN_CONTRACT_ADDRESS:
        return None
    try:
        from web3 import Web3

        w3 = Web3(Web3.HTTPProvider(CHAIN_RPC_URL, request_kwargs={"timeout": 5}))
        if not w3.is_connected():
            return None
        acct = w3.eth.account.from_key(CHAIN_PRIVATE_KEY)
        contract = w3.eth.contract(
            address=Web3.to_checksum_address(CHAIN_CONTRACT_ADDRESS),
            abi=JOB_ANCHOR_ABI,
        )
        return w3, acct, contract
    except Exception as exc:
        logger.warning("Chain client init failed: %s", exc)
        return None


def anchor_record_hash(record_hash_hex: str) -> dict[str, Any]:
    """Write ONLY the 32-byte job hash on-chain (zero PII, zero photos) for public tamper proof."""
    ctx = _get_contract()
    if ctx is None:
        return {"anchored": False, "tx_hash": None, "status": "chain_disabled_or_unreachable"}

    w3, acct, contract = ctx
    try:
        tx = contract.functions.anchor(_hex_to_bytes32(record_hash_hex)).build_transaction(
            {
                "from": acct.address,
                "nonce": w3.eth.get_transaction_count(acct.address),
                "gas": 150000,
                "gasPrice": w3.eth.gas_price,
            }
        )
        signed = acct.sign_transaction(tx)
        tx_hash = w3.eth.send_raw_transaction(signed.raw_transaction)
        receipt = w3.eth.wait_for_transaction_receipt(tx_hash, timeout=15)
        return {
            "anchored": receipt.status == 1,
            "tx_hash": tx_hash.hex(),
            "block_number": receipt.blockNumber,
            "status": "anchored" if receipt.status == 1 else "reverted",
        }
    except Exception as exc:
        logger.warning("On-chain anchor failed: %s", exc)
        return {"anchored": False, "tx_hash": None, "status": f"error: {exc}"}


def verify_record_hash_on_chain(record_hash_hex: str) -> dict[str, Any]:
    """Ask JobAnchor.sol if a given job hash was permanently recorded and when."""
    ctx = _get_contract()
    if ctx is None:
        return {"checked": False, "exists": None, "timestamp": None, "status": "chain_disabled_or_unreachable"}

    _, _, contract = ctx
    try:
        exists, ts = contract.functions.verify(_hex_to_bytes32(record_hash_hex)).call()
        return {"checked": True, "exists": bool(exists), "timestamp": int(ts), "status": "ok"}
    except Exception as exc:
        logger.warning("On-chain verify failed: %s", exc)
        return {"checked": False, "exists": None, "timestamp": None, "status": f"error: {exc}"}

import crypto from "node:crypto";
import { Router } from "express";
import { ethers } from "ethers";
import { MerkleTree } from "merkletreejs";
import { DEFAULT_TENANT_ID, query } from "../db.js";

const JOB_ANCHOR_ABI = [
  "function anchor(bytes32 recordHash) external",
  "function verify(bytes32 recordHash) external view returns (bool exists, uint256 timestamp)",
  "event JobAnchored(bytes32 indexed recordHash, uint256 timestamp, address indexed submitter)",
];
const PASSPORT_ABI = [
  "function issue(bytes32 payloadHash) external",
  "function revoke(bytes32 payloadHash) external",
  "function verify(bytes32 payloadHash) external view returns (bool valid, bool isRevoked, uint256 timestamp)",
];

// Normalises a 64-char SHA-256 hex digest into Solidity bytes32 format.
const toBytes32 = (hex) => (hex.startsWith("0x") ? hex : `0x${hex}`);

// Returns an ethers v6 signer and contract instance when CHAIN_ENABLED=true and configured.
function getContract(address, abi) {
  if (process.env.CHAIN_ENABLED !== "true" || !address) return null;
  const rpcUrl = process.env.CHAIN_RPC_URL || "http://127.0.0.1:8545";
  const privKey = process.env.CHAIN_PRIVATE_KEY || "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(privKey, provider);
  return new ethers.Contract(address, abi, wallet);
}

// Anchors a single job hash on JobAnchor.sol when chain is enabled, else returns not_anchored.
export async function anchorJobHash(recordHashHex) {
  const contract = getContract(process.env.JOB_ANCHOR_ADDRESS, JOB_ANCHOR_ABI);
  if (!contract) return { anchored: false, tx_hash: null, status: "not_anchored" };
  try {
    const tx = await contract.anchor(toBytes32(recordHashHex));
    const receipt = await tx.wait();
    return { anchored: receipt.status === 1, tx_hash: tx.hash, block_number: receipt.blockNumber, status: "anchored" };
  } catch (err) {
    return { anchored: false, tx_hash: null, status: `error: ${err.shortMessage || err.message}` };
  }
}

// Checks JobAnchor.sol to verify whether a given SHA-256 hash exists on-chain and when it was anchored.
export async function verifyHashOnChain(recordHashHex) {
  const contract = getContract(process.env.JOB_ANCHOR_ADDRESS, JOB_ANCHOR_ABI);
  if (!contract) return { checked: false, exists: null, timestamp: null, status: "not_anchored" };
  try {
    const [exists, ts] = await contract.verify(toBytes32(recordHashHex));
    return { checked: true, exists: Boolean(exists), timestamp: Number(ts), status: "ok" };
  } catch (err) {
    return { checked: false, exists: null, timestamp: null, status: `error: ${err.shortMessage || err.message}` };
  }
}

// Anchors a Farm Credit Passport credential hash on PassportRegistry.sol when enabled.
export async function anchorPassportHash(payloadHashHex) {
  const contract = getContract(process.env.PASSPORT_REGISTRY_ADDRESS, PASSPORT_ABI);
  if (!contract) return { anchored: false, tx_hash: null, status: "not_anchored" };
  try {
    const tx = await contract.issue(toBytes32(payloadHashHex));
    const receipt = await tx.wait();
    return { anchored: receipt.status === 1, tx_hash: tx.hash, block_number: receipt.blockNumber, status: "anchored" };
  } catch (err) {
    return { anchored: false, tx_hash: null, status: `error: ${err.shortMessage || err.message}` };
  }
}

// Builds a daily Merkle root across all job hashes and ML decision hashes and optionally anchors it on-chain.
export async function anchorDailyMerkleRoot() {
  const jobHashes = (await query("SELECT record_hash FROM jobs WHERE record_hash IS NOT NULL")).rows.map((r) => r.record_hash);
  const mlHashes = (await query("SELECT inputs_hash FROM ml_decisions")).rows.map((r) => r.inputs_hash);
  const leavesRaw = [...jobHashes, ...mlHashes];
  if (!leavesRaw.length) return { status: "no_leaves", merkle_root: null, leaf_count: 0 };

  const hashFn = (data) => crypto.createHash("sha256").update(data).digest();
  const leaves = leavesRaw.map((h) => Buffer.from(h, "hex"));
  const tree = new MerkleTree(leaves, hashFn, { sortPairs: true });
  const rootHex = tree.getRoot().toString("hex");
  const chainRes = await anchorJobHash(rootHex);

  const { rows } = await query(
    `INSERT INTO anchors(tenant_id, merkle_root, leaf_count, tx_hash, status)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (merkle_root) DO UPDATE SET tx_hash = COALESCE(EXCLUDED.tx_hash, anchors.tx_hash), status = EXCLUDED.status
     RETURNING *`,
    [DEFAULT_TENANT_ID, rootHex, leavesRaw.length, chainRes.tx_hash, chainRes.anchored ? "anchored" : "not_anchored"]
  );
  return { ...rows[0], chain: chainRes };
}

export const chainRouter = Router();

// Lists anchored daily Merkle roots for the Audit/Verify page.
chainRouter.get("/anchors", async (_req, res) => {
  const { rows } = await query("SELECT * FROM anchors ORDER BY anchored_at DESC LIMIT 20");
  res.json(rows);
});

// Triggers daily Merkle batching of all job + ML decision hashes.
chainRouter.post("/anchors/merkle", async (_req, res) => {
  res.json(await anchorDailyMerkleRoot());
});

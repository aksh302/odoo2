// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title JobAnchor
 * @notice Minimal tamper-evidence registry for Dharti OS job record hashes.
 *         Stores ONLY SHA-256 hashes (bytes32) — NO PII, NO photos.
 *         TODO: Upgrade to daily Merkle root batching for Polygon Amoy gas savings.
 */
contract JobAnchor {
    mapping(bytes32 => uint256) private _anchoredAt;

    event JobAnchored(bytes32 indexed recordHash, uint256 timestamp, address indexed submitter);

    function anchor(bytes32 recordHash) external {
        require(recordHash != bytes32(0), "Empty hash not allowed");
        require(_anchoredAt[recordHash] == 0, "Hash already anchored");
        _anchoredAt[recordHash] = block.timestamp;
        emit JobAnchored(recordHash, block.timestamp, msg.sender);
    }

    function verify(bytes32 recordHash) external view returns (bool exists, uint256 timestamp) {
        uint256 ts = _anchoredAt[recordHash];
        return (ts != 0, ts);
    }
}

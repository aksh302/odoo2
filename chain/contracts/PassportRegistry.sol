// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title PassportRegistry
 * @notice Minimal issuer & credential hash registry for Dharti OS Farm Credit Passports.
 *         Stores ONLY bytes32 hashes — zero farmer PII, zero phone numbers, zero documents.
 */
contract PassportRegistry {
    address public owner;
    mapping(address => bool) public issuers;
    mapping(bytes32 => uint256) public issuedAt;
    mapping(bytes32 => bool) public revoked;

    event IssuerUpdated(address indexed issuer, bool allowed);
    event CredentialIssued(bytes32 indexed payloadHash, address indexed issuer, uint256 timestamp);
    event CredentialRevoked(bytes32 indexed payloadHash, address indexed revoker, uint256 timestamp);

    modifier onlyOwner() {
        require(msg.sender == owner, "Only owner");
        _;
    }

    modifier onlyIssuer() {
        require(issuers[msg.sender], "Not an authorised issuer");
        _;
    }

    constructor() {
        owner = msg.sender;
        issuers[msg.sender] = true;
    }

    // Grants or revokes permission for an agri hub address to issue passport credentials.
    function setIssuer(address issuer, bool allowed) external onlyOwner {
        issuers[issuer] = allowed;
        emit IssuerUpdated(issuer, allowed);
    }

    // Anchors a signed Farm Credit Passport hash permanently on-chain.
    function issue(bytes32 payloadHash) external onlyIssuer {
        require(payloadHash != bytes32(0), "Empty hash");
        require(issuedAt[payloadHash] == 0, "Already issued");
        issuedAt[payloadHash] = block.timestamp;
        emit CredentialIssued(payloadHash, msg.sender, block.timestamp);
    }

    // Revokes a previously issued credential hash if fraud or dispute occurs later.
    function revoke(bytes32 payloadHash) external onlyIssuer {
        require(issuedAt[payloadHash] != 0, "Unknown credential");
        revoked[payloadHash] = true;
        emit CredentialRevoked(payloadHash, msg.sender, block.timestamp);
    }

    // Verifies whether a credential hash is authentic, unrevoked, and when it was issued.
    function verify(bytes32 payloadHash) external view returns (bool valid, bool isRevoked, uint256 timestamp) {
        uint256 ts = issuedAt[payloadHash];
        return (ts != 0 && !revoked[payloadHash], revoked[payloadHash], ts);
    }
}

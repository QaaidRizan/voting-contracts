// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title VotingSystem
 * @notice A blockchain-based voting system that manages elections, candidates,
 *         voter whitelisting, and vote casting on-chain.
 *
 * Architecture:
 * - The contract owner (admin) creates elections and manages candidates.
 * - Voters are whitelisted by the admin (triggered after off-chain KYC approval).
 * - Eligible voters may cast a vote and change it while the election is OPEN
 *   and before endTime; after the deadline the choice is locked.
 * - Every cast and every update emits an on-chain event for the audit trail.
 * - All vote counts and state live on-chain; metadata (names, bios) is off-chain.
 */
contract VotingSystem {
    // ─── Enums ────────────────────────────────────────────────────────────────

    /// @notice Mirrors the off-chain Election lifecycle: DRAFT → OPEN → CLOSED
    enum ElectionStatus {
        DRAFT,
        OPEN,
        CLOSED
    }

    // ─── Structs ──────────────────────────────────────────────────────────────

    struct Election {
        uint256 id;
        ElectionStatus status;
        uint256 startTime;   // Unix timestamp
        uint256 endTime;     // Unix timestamp
        uint256[] candidateIds;
        bool exists;
    }

    struct Candidate {
        uint256 id;
        uint256 electionId;
        uint256 voteCount;
        bool exists;
    }

    // ─── State Variables ──────────────────────────────────────────────────────

    address public owner;

    uint256 private _electionCounter;
    uint256 private _candidateCounter;

    /// @dev electionId => Election
    mapping(uint256 => Election) public elections;

    /// @dev candidateId => Candidate
    mapping(uint256 => Candidate) public candidates;

    /// @dev electionId => voterAddress => bool (has voted at least once)
    mapping(uint256 => mapping(address => bool)) public hasVoted;

    /// @dev electionId => voterAddress => candidateId currently chosen (0 = none)
    mapping(uint256 => mapping(address => uint256)) public voteChoice;

    /// @dev electionId => voterAddress => bool (is whitelisted)
    mapping(uint256 => mapping(address => bool)) public isWhitelisted;

    // ─── Events ───────────────────────────────────────────────────────────────

    event ElectionCreated(uint256 indexed electionId, uint256 startTime, uint256 endTime);
    event ElectionOpened(uint256 indexed electionId);
    event ElectionClosed(uint256 indexed electionId);
    event CandidateAdded(uint256 indexed electionId, uint256 indexed candidateId);
    event CandidateRemoved(uint256 indexed electionId, uint256 indexed candidateId);
    event VoterWhitelisted(uint256 indexed electionId, address indexed voter);
    event VoterRemovedFromWhitelist(uint256 indexed electionId, address indexed voter);
    /// @notice First vote submission for an election.
    event VoteCasted(uint256 indexed electionId, uint256 indexed candidateId, address indexed voter);
    /// @notice Vote change before the deadline; previous and new choices are both recorded.
    event VoteUpdated(
        uint256 indexed electionId,
        uint256 indexed previousCandidateId,
        uint256 indexed newCandidateId,
        address voter
    );

    // ─── Errors ───────────────────────────────────────────────────────────────

    error OnlyOwner();
    error ElectionNotFound(uint256 electionId);
    error CandidateNotFound(uint256 candidateId);
    error InvalidStatusTransition(ElectionStatus current, ElectionStatus next);
    error ElectionMustBeDraft(uint256 electionId);
    error ElectionMustBeOpen(uint256 electionId);
    error NotWhitelisted(uint256 electionId, address voter);
    error CandidateNotInElection(uint256 electionId, uint256 candidateId);
    error InvalidTimeRange();
    error BeforeElectionStartTime();
    error BeyondElectionEndTime();
    error VotingPeriodNotEnded();
    error SameCandidateSelected(uint256 electionId, uint256 candidateId, address voter);
    // ─── Modifiers ────────────────────────────────────────────────────────────

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier electionExists(uint256 electionId) {
        if (!elections[electionId].exists) revert ElectionNotFound(electionId);
        _;
    }

    modifier candidateExists(uint256 candidateId) {
        if (!candidates[candidateId].exists) revert CandidateNotFound(candidateId);
        _;
    }

    // ─── Constructor ──────────────────────────────────────────────────────────

    constructor() {
        owner = msg.sender;
    }

    // ─── Admin: Election Management ───────────────────────────────────────────

    /**
     * @notice Creates a new election in DRAFT status.
     * @param startTime Unix timestamp when the election opens for voting.
     * @param endTime   Unix timestamp when the election closes.
     * @return electionId The on-chain ID of the newly created election.
     */
    function createElection(
        uint256 startTime,
        uint256 endTime
    ) external onlyOwner returns (uint256 electionId) {
        if (startTime >= endTime) revert InvalidTimeRange();

        _electionCounter++;
        electionId = _electionCounter;

        elections[electionId] = Election({
            id: electionId,
            status: ElectionStatus.DRAFT,
            startTime: startTime,
            endTime: endTime,
            candidateIds: new uint256[](0),
            exists: true
        });

        emit ElectionCreated(electionId, startTime, endTime);
    }

    /**
     * @notice Transitions an election from DRAFT → OPEN, allowing voting.
     */
    function openElection(uint256 electionId)
        external
        onlyOwner
        electionExists(electionId)
    {
        Election storage election = elections[electionId];
        if (election.status != ElectionStatus.DRAFT) {
            revert InvalidStatusTransition(election.status, ElectionStatus.OPEN);
        }
        election.status = ElectionStatus.OPEN;
        emit ElectionOpened(electionId);
    }

    /**
     * @notice Transitions an election from OPEN → CLOSED, ending voting.
     */
    function closeElection(uint256 electionId)
        external
        onlyOwner
        electionExists(electionId)
    {
        Election storage election = elections[electionId];
        if (election.status != ElectionStatus.OPEN) {
            revert InvalidStatusTransition(election.status, ElectionStatus.CLOSED);
        }
        election.status = ElectionStatus.CLOSED;
        emit ElectionClosed(electionId);
    }

    /**
     * @notice Anyone may finalize an OPEN election after endTime so results
     *         become permanently CLOSED without waiting for the admin.
     */
    function finalizeElection(uint256 electionId)
        external
        electionExists(electionId)
    {
        Election storage election = elections[electionId];
        if (election.status != ElectionStatus.OPEN) {
            revert InvalidStatusTransition(election.status, ElectionStatus.CLOSED);
        }
        if (block.timestamp <= election.endTime) {
            revert VotingPeriodNotEnded();
        }
        election.status = ElectionStatus.CLOSED;
        emit ElectionClosed(electionId);
    }

    // ─── Admin: Candidate Management ──────────────────────────────────────────

    /**
     * @notice Adds a candidate to a DRAFT election.
     * @return candidateId The on-chain ID of the newly added candidate.
     */
    function addCandidate(uint256 electionId)
        external
        onlyOwner
        electionExists(electionId)
        returns (uint256 candidateId)
    {
        Election storage election = elections[electionId];
        if (election.status != ElectionStatus.DRAFT) {
            revert ElectionMustBeDraft(electionId);
        }

        _candidateCounter++;
        candidateId = _candidateCounter;

        candidates[candidateId] = Candidate({
            id: candidateId,
            electionId: electionId,
            voteCount: 0,
            exists: true
        });

        election.candidateIds.push(candidateId);
        emit CandidateAdded(electionId, candidateId);
    }

    /**
     * @notice Removes a candidate from a DRAFT election.
     */
    function removeCandidate(uint256 electionId, uint256 candidateId)
        external
        onlyOwner
        electionExists(electionId)
        candidateExists(candidateId)
    {
        Election storage election = elections[electionId];
        if (election.status != ElectionStatus.DRAFT) {
            revert ElectionMustBeDraft(electionId);
        }
        if (candidates[candidateId].electionId != electionId) {
            revert CandidateNotInElection(electionId, candidateId);
        }

        // Remove from the array by swapping with the last element
        uint256[] storage ids = election.candidateIds;
        for (uint256 i = 0; i < ids.length; i++) {
            if (ids[i] == candidateId) {
                ids[i] = ids[ids.length - 1];
                ids.pop();
                break;
            }
        }

        candidates[candidateId].exists = false;
        emit CandidateRemoved(electionId, candidateId);
    }

    // ─── Admin: Voter Whitelisting ─────────────────────────────────────────────

    /**
     * @notice Whitelists a voter for a specific election after off-chain KYC approval.
     *         Called by the backend admin service once the voter is APPROVED in PostgreSQL.
     */
    function whitelistVoter(uint256 electionId, address voter)
        external
        onlyOwner
        electionExists(electionId)
    {
        isWhitelisted[electionId][voter] = true;
        emit VoterWhitelisted(electionId, voter);
    }

    /**
     * @notice Batch-whitelist multiple voters for a single election (gas efficient).
     */
    function whitelistVotersBatch(uint256 electionId, address[] calldata voters)
        external
        onlyOwner
        electionExists(electionId)
    {
        for (uint256 i = 0; i < voters.length; i++) {
            isWhitelisted[electionId][voters[i]] = true;
            emit VoterWhitelisted(electionId, voters[i]);
        }
    }

    /**
     * @notice Removes a voter from the whitelist of a specific election.
     */
    function removeVoterFromWhitelist(uint256 electionId, address voter)
        external
        onlyOwner
        electionExists(electionId)
    {
        isWhitelisted[electionId][voter] = false;
        emit VoterRemovedFromWhitelist(electionId, voter);
    }

    // ─── Voter: Cast / Update Vote ────────────────────────────────────────────

    /**
     * @notice Casts or updates a vote for a candidate in an OPEN election.
     *         - First call: records the vote and emits VoteCasted.
     *         - Later calls (before endTime): moves the vote to a new candidate,
     *           adjusts tallies, and emits VoteUpdated.
     *         - After endTime (or once CLOSED): all changes are rejected — vote is locked.
     * @param electionId  The ID of the election to vote in.
     * @param candidateId The ID of the candidate to vote for.
     */
    function castVote(uint256 electionId, uint256 candidateId)
        external
        electionExists(electionId)
        candidateExists(candidateId)
    {
        Election storage election = elections[electionId];

        // Enforce election is OPEN
        if (election.status != ElectionStatus.OPEN) {
            revert ElectionMustBeOpen(electionId);
        }

        // Enforce voting window [startTime, endTime]
        if (block.timestamp < election.startTime) {
            revert BeforeElectionStartTime();
        }
        if (block.timestamp > election.endTime) {
            revert BeyondElectionEndTime();
        }

        // Enforce voter is whitelisted
        if (!isWhitelisted[electionId][msg.sender]) {
            revert NotWhitelisted(electionId, msg.sender);
        }

        // Enforce candidate belongs to this election
        if (candidates[candidateId].electionId != electionId) {
            revert CandidateNotInElection(electionId, candidateId);
        }

        uint256 previousCandidateId = voteChoice[electionId][msg.sender];

        if (previousCandidateId == 0) {
            // First submission
            voteChoice[electionId][msg.sender] = candidateId;
            hasVoted[electionId][msg.sender] = true;
            candidates[candidateId].voteCount += 1;
            emit VoteCasted(electionId, candidateId, msg.sender);
            return;
        }

        // Update path — reject no-op (same candidate)
        if (previousCandidateId == candidateId) {
            revert SameCandidateSelected(electionId, candidateId, msg.sender);
        }

        // Move tallies: -1 previous, +1 new
        candidates[previousCandidateId].voteCount -= 1;
        candidates[candidateId].voteCount += 1;
        voteChoice[electionId][msg.sender] = candidateId;

        emit VoteUpdated(electionId, previousCandidateId, candidateId, msg.sender);
    }

    // ─── View Functions ───────────────────────────────────────────────────────

    /**
     * @notice Returns the candidate IDs for a given election.
     */
    function getCandidateIds(uint256 electionId)
        external
        view
        electionExists(electionId)
        returns (uint256[] memory)
    {
        return elections[electionId].candidateIds;
    }

    /**
     * @notice Returns the vote count for a specific candidate.
     */
    function getVoteCount(uint256 candidateId)
        external
        view
        candidateExists(candidateId)
        returns (uint256)
    {
        return candidates[candidateId].voteCount;
    }

    /**
     * @notice Returns full vote results for all candidates in an election.
     *         Tallies are maintained on-chain and available live while OPEN
     *         and as final results after endTime / CLOSED.
     * @return candidateIds Array of candidate IDs.
     * @return voteCounts   Corresponding vote counts.
     */
    function getElectionResults(uint256 electionId)
        external
        view
        electionExists(electionId)
        returns (uint256[] memory candidateIds, uint256[] memory voteCounts)
    {
        candidateIds = elections[electionId].candidateIds;
        uint256 len = candidateIds.length;
        voteCounts = new uint256[](len);
        for (uint256 i = 0; i < len; i++) {
            voteCounts[i] = candidates[candidateIds[i]].voteCount;
        }
    }

    /**
     * @notice Returns the current status of an election.
     */
    function getElectionStatus(uint256 electionId)
        external
        view
        electionExists(electionId)
        returns (ElectionStatus)
    {
        return elections[electionId].status;
    }

    /**
     * @notice Voting window and whether results should be treated as final.
     *         Final = CLOSED or past endTime (votes locked even if still OPEN).
     */
    function getElectionTransparency(uint256 electionId)
        external
        view
        electionExists(electionId)
        returns (
            ElectionStatus status,
            uint256 startTime,
            uint256 endTime,
            bool votingOpen,
            bool resultsFinal
        )
    {
        Election storage election = elections[electionId];
        status = election.status;
        startTime = election.startTime;
        endTime = election.endTime;
        votingOpen =
            election.status == ElectionStatus.OPEN &&
            block.timestamp >= election.startTime &&
            block.timestamp <= election.endTime;
        resultsFinal =
            election.status == ElectionStatus.CLOSED ||
            block.timestamp > election.endTime;
    }

    /**
     * @notice Checks whether a voter has already voted in an election.
     */
    function checkHasVoted(uint256 electionId, address voter)
        external
        view
        returns (bool)
    {
        return hasVoted[electionId][voter];
    }

    /**
     * @notice Returns the candidate currently selected by a voter (0 if none).
     */
    function getVoteChoice(uint256 electionId, address voter)
        external
        view
        returns (uint256)
    {
        return voteChoice[electionId][voter];
    }

    /**
     * @notice Checks whether a voter is whitelisted for an election.
     */
    function checkIsWhitelisted(uint256 electionId, address voter)
        external
        view
        returns (bool)
    {
        return isWhitelisted[electionId][voter];
    }

    /**
     * @notice Returns the total number of elections created.
     */
    function electionCount() external view returns (uint256) {
        return _electionCounter;
    }

    /**
     * @notice Returns the total number of candidates created across all elections.
     */
    function candidateCount() external view returns (uint256) {
        return _candidateCounter;
    }

    // ─── Admin Transfer ───────────────────────────────────────────────────────

    /**
     * @notice Transfers contract ownership to a new admin wallet.
     */
    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "VotingSystem: zero address");
        owner = newOwner;
    }
}

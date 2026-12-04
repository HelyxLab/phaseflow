/** Full schema fixture, deliberately not real hashes or cryptographic proof. */
export function syntheticConsensusHeader({height,time,last_block_id,chain_id="genesis_29-2"}){
  return {version:{block:"11"},chain_id,height,time,last_block_id,last_commit_hash:"1".repeat(64),data_hash:"2".repeat(64),
    validators_hash:"3".repeat(64),next_validators_hash:"3".repeat(64),consensus_hash:"5".repeat(64),app_hash:"6".repeat(64),
    last_results_hash:"7".repeat(64),evidence_hash:"8".repeat(64),proposer_address:"9".repeat(40)};
}

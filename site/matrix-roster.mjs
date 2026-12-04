/** Bounded presentation history. Only addresses and their display labels
 * carry forward. Consensus observations and power always come from the observer.
 */
export function createMatrixRoster(){
  const retained=new Map();
  let current=null;

  function remember(identities){
    if(!current||!identities.size)return;
    let names;
    for(const address of current.addresses){
      const identity=identities.get(address);
      const name=identity?.fullMoniker??identity?.moniker;
      if(name&&name!==current.names.get(address)){
        names??=new Map(current.names);
        names.set(address,name);
      }
    }
    if(names){current={...current,names};retained.set(current.height,current);}
  }

  function sync(height,roster,activeHeight,identities){
    if(!roster)return;
    const qualification=roster.qualification;
    if(qualification?.status==="mismatched"){
      retained.delete(height);
      if(current?.height===height)current=[...retained.values()].at(-1)??null;
      return;
    }
    if(height!==activeHeight||qualification?.code==="roster-qualification-pending")return;

    // Fill departures' slots first, preserving surviving positions where possible.
    const incoming=new Set(roster.addresses);
    const prior=current?.addresses??[];
    if(current?.height===height&&prior.length===incoming.size&&prior.every(address=>incoming.has(address)))return;
    const remaining=prior.map(address=>incoming.delete(address)?address:null);
    const arrivals=incoming.values();
    const addresses=remaining.map(address=>address??arrivals.next().value).filter(Boolean);
    addresses.push(...arrivals);
    const names=new Map();
    for(const address of addresses){
      const name=current?.names.get(address);
      if(name)names.set(address,name);
    }
    current={height,addresses,names};
    retained.set(height,current);
    remember(identities);
    while(retained.size>3)retained.delete(retained.keys().next().value);
  }

  return {sync,remember,read:()=>current,clear(){retained.clear();current=null;}};
}

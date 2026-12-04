import {historicalLink} from "./historical-core.mjs";

/** Aggregate exact matched attendance, extending a run only across a linked pair. */
export function participationPatterns(samples){
  const ordered=samples.filter(s=>s.state!=="inconsistent").sort((a,b)=>BigInt(a.height)<BigInt(b.height)?-1:BigInt(a.height)>BigInt(b.height)?1:0);
  const found=new Map();
  for(const [i,sample] of ordered.entries()){
    const height=BigInt(sample.height);
    const linked=sample.adjacency?.status!=="inconsistent"&&
      historicalLink(ordered[i-1]?.headerLink,sample.headerLink).status==="linked";
    for(const entry of sample.rows){
      if(!["block","nil","absent"].includes(entry.kind))continue;
      let v=found.get(entry.address);
      if(!v)found.set(entry.address,v={address:entry.address,matched:0,block:0,nil:0,absent:0,streak:0,lastAbsent:null,run:0});
      v.matched++;v[entry.kind]++;
      if(entry.kind==="absent"){
        v.run=linked&&v.lastAbsent!==null&&height===v.lastAbsent+1n?v.run+1:1;
        v.streak=Math.max(v.streak,v.run);v.lastAbsent=height;
      }else{v.run=0;v.lastAbsent=null;}
    }
  }
  return [...found.values()].map(({lastAbsent,run,...value})=>value).sort((a,b)=>a.address<b.address?-1:a.address>b.address?1:0);
}

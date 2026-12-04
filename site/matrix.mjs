/** Presentation only; the core neither knows the DOM nor invents names. */
export const STATES={
  "target block":["✓","Target block"],"other block":["◇","Other block"],"nil":["Ø","Nil"],
  "not seen":["·","Not observed"],"unknown":["?","Unknown coverage"],
  "conflicting observations":["!","Conflicting observations"],"unmatched index":["!","Conflicting validator index"],
  "block":["◆","Observed block (no selected target)"]
};
export function createMatrix(root,inspect){
  const buttons=new Map();
  let order="",queryCache=null,current=null;
  function mark(node,kind,phase){
    const [symbol,label]=STATES[kind]??STATES.unknown;
    node.textContent=symbol;node.title=phase+": "+label;node.dataset.kind=kind;
  }
  function update(rows,query="",selected=null){
    if(selected!==current){buttons.get(current)?.b.removeAttribute("aria-current");current=selected;
      buttons.get(current)?.b.setAttribute("aria-current","true");}
    const ids=[...rows.keys()].join(":");
    if(order!==ids){
      order=ids;
      const wasInside=root.contains(document.activeElement)&&root!==document.activeElement;
      const active=document.activeElement;
      for(const [addr,el] of buttons)if(!rows.has(addr)){el.b.remove();buttons.delete(addr);}
      let next=root.firstElementChild;
      for(const address of rows.keys()){
        let entry=buttons.get(address);
        if(!entry){
          const b=document.createElement("button"), id=document.createElement("span"), marks=document.createElement("span"),
                prev=document.createElement("span"), pre=document.createElement("span"), weight=document.createElement("small"),
                text=document.createElement("span"),proposer=document.createElement("span");
          b.type="button";b.className="validator";b.dataset.address=address;
          b.setAttribute("aria-controls","validator-focus");
          if(address===current)b.setAttribute("aria-current","true");
          id.className="validator-id";text.dir="auto";id.append(text);marks.className="marks";marks.setAttribute("aria-hidden","true");marks.append(prev,pre);
          proposer.className="validator-proposer";proposer.textContent="P";proposer.title="Proposer";proposer.setAttribute("aria-hidden","true");
          b.append(id,marks,weight,proposer);b.addEventListener("click",()=>inspect(address));
          entry={b,id,text,prev,pre,weight,proposer,last:null,shortAddress:address.slice(0,5)+"…"+address.slice(-4)};
          buttons.set(address,entry);
        }
        if(entry.b!==next)root.insertBefore(entry.b,next);
        next=entry.b.nextElementSibling;
      }
      if(wasInside&&active!==document.activeElement){
        (root.contains(active)?active:root).focus({preventScroll:true});
      }
    }
    let visible=0;
    const upper=query.toUpperCase(), lower=query.toLowerCase();
    for(const row of rows.values()){
      const el=buttons.get(row.address), previous=el.last;
      const nameChanged=!previous||previous.moniker!==row.moniker;
      if(nameChanged||queryCache!==query){
        const hidden=!(row.address.includes(upper)||row.moniker?.toLowerCase().includes(lower));
        if(hidden!==el.b.hidden)el.b.hidden=hidden;
      }
      if(!el.b.hidden)visible++;
      const powerChanged=previous?.share!==row.share, prevoteChanged=previous?.prevote!==row.prevote,
        precommitChanged=previous?.precommit!==row.precommit, proposerChanged=previous?.proposer!==row.proposer,
        membershipChanged=previous?.provisional!==row.provisional;
      if(!nameChanged&&!powerChanged&&!prevoteChanged&&!precommitChanged&&!proposerChanged&&!membershipChanged)continue;
      el.last=row;
      if(nameChanged){
        el.text.textContent=row.moniker??el.shortAddress;
        el.id.title=row.moniker??row.address;
      }
      if(powerChanged)el.weight.textContent=row.share;
      if(prevoteChanged)mark(el.prev,row.prevote,"Prevote");
      if(precommitChanged)mark(el.pre,row.precommit,"Precommit");
      if(proposerChanged)el.proposer.hidden=!row.proposer;
      if(membershipChanged)el.b.classList.toggle("validator-provisional",row.provisional);
      el.b.setAttribute("aria-label",[(row.moniker?row.moniker+" · ":"")+row.address,row.provisional?"Membership unconfirmed":"",
        row.share,row.proposer?"Proposer":"",el.prev.title,el.pre.title].filter(Boolean).join(", "));
    }
    queryCache=query;
    return visible;
  }
  return {update,button:address=>buttons.get(address)?.b};
}

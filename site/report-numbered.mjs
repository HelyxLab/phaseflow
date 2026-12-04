// The existing whitelisted print tree is the only input. Split flow containers;
// charts, complete tables and prose blocks stay intact unless a table needs rows split.
const flow=new Set(["pf-story","pf-story-section","pf-story-appendix","pf-paper-section","pf-paper-identifier-register"]);
const heading=e=>/^H[1-6]$/.test(e.tagName);
const MAX_PAGES=100, MAX_BLOCKS=7000;
// Repeated table captions and headings are not evidence rows. Check actual
// row payloads and prose in order before allowing print.
const signature=(root)=>Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,tbody tr,svg,meter"),
  e=>[e.localName,e.textContent,e.localName==="meter"?e.getAttribute("value"):null]);

function units(parent){
  const out=[], pending=[];
  for(const node of parent.children){
    if(heading(node)){pending.push(node);continue;}
    const nested=node.tagName==="ARTICLE"||[...node.classList].some(c=>flow.has(c));
    for(const item of nested?units(node):[{node,path:[],lead:[]}]){
      const lead=pending.splice(0);
      out.push({node:item.node,path:[parent,...item.path],lead:[...lead.map(e=>({e,at:0})),...item.lead.map(x=>({e:x.e,at:x.at+1}))]});
    }
  }
  for(const node of pending)out.push({node,path:[parent],lead:[]});
  return out;
}
export function paginateLocalReport(root){
  const d=root.ownerDocument, original=root.querySelector("main");
  if(!original)throw Error("No report to paginate.");
  const parsed=units(original), contentSignature=JSON.stringify(signature(original));
  if(parsed.length>MAX_BLOCKS)throw Error("Numbered layout exceeds its block limit.");
  const create=(tag,cls)=>{const e=d.createElement(tag);e.className=cls;return e;};
  const pages=[];
  root.classList.add("pf-paged-stage");
  root.replaceChildren();
  function page(){
    if(pages.length>=MAX_PAGES)throw Error("Numbered layout exceeds its page limit.");
    const sheet=create("article","pf-paged-sheet");
    const content=create("div","pf-paged-content");
    sheet.append(content);root.append(sheet);
    const value={sheet,content,cache:new Map(),blocks:0,cover:false};pages.push(value);return value;
  }
  let cur=page();
  function printNode(item,node=item.node,lead=item.lead){
    const added=[],keys=[];let target=cur.content;
    for(let i=0;i<item.path.length;i++){
      const source=item.path[i];
      let box=cur.cache.get(source);
      if(!box){box=source.cloneNode(false);target.append(box);added.push(box);keys.push(source);cur.cache.set(source,box);}
      target=box;
      for(const h of lead.filter(x=>x.at===i)){
        const el=h.e.cloneNode(true);target.append(el);added.push(el);
      }
    }
    const copy=node.cloneNode(true);target.append(copy);added.push(copy);
    return {undo(){for(const e of added.reverse())e.remove();for(const k of keys)cur.cache.delete(k);}};
  }
  function append(item,node=item.node,lead=item.lead){
    const patch=printNode(item,node,lead);
    if(cur.content.scrollHeight<=cur.content.clientHeight){cur.blocks++;return true;}
    patch.undo();return false;
  }
  try{
    let inAppendix=false;
    for(const item of parsed){
      if(!inAppendix&&item.path.some(e=>e.classList.contains("pf-story-appendix"))){
        inAppendix=true;
        if(cur.blocks)cur=page();
      }
      if(item.node.classList.contains("pf-paper-cover")){
        if(!append(item))throw Error("Cover cannot fit.");
        cur.cover=true;cur=page();continue;
      }
      if(append(item))continue;
      const body=item.node.querySelector("table")?.tBodies?.[0];
      if(!body||body.rows.length<4){
        if(cur.blocks){cur=page();if(append(item))continue;}
        if(!body||!body.rows.length)throw Error("A report block cannot fit on one numbered page.");
      }
      const frame=item.node.cloneNode(true), frameBody=frame.querySelector("tbody");
      let offset=0,lead=item.lead;
      while(offset<body.rows.length){
        frameBody.replaceChildren();
        let kept=0;
        for(let end=offset;end<body.rows.length;end++){
          frameBody.append(body.rows[end].cloneNode(true));
          const patch=printNode(item,frame,lead);
          const fits=cur.content.scrollHeight<=cur.content.clientHeight;
          patch.undo();
          if(!fits){frameBody.lastChild.remove();break;}
          kept++;
        }
        if(cur.blocks&&kept<Math.min(2,body.rows.length-offset)){cur=page();continue;}
        if(!kept)throw Error("A table row cannot fit on a numbered page.");
        // Avoid a lone final row where the previous fragment has room to leave two.
        if(body.rows.length-offset-kept===1&&kept>2){frameBody.lastChild.remove();kept--;}
        if(!append(item,frame,lead))throw Error("A table fragment could not fit.");
        offset+=kept;
        if(offset<body.rows.length){cur=page();lead=[];}
      }
    }
    if(!cur.blocks){cur.sheet.remove();pages.pop();}
    if(JSON.stringify(signature(root))!==contentSignature)throw Error("Numbered layout did not preserve all report content.");
    const dark=root.classList.contains("pf-paper-dark");
    pages.forEach((p,i)=>{
      if(p.cover)return;
      for(const [where,left,right] of [
        ["top","Helyx / Phaseflow",dark?"Dark Edition":"Consensus Observatory"],
        ["bottom","Local Evidence Report",`Page ${i+1} / ${pages.length}`]
      ]){
        const el=create("div","pf-paged-running pf-paged-"+where);
        for(const value of [left,right]){const text=create("span","");text.textContent=value;el.append(text);}
        p.sheet.append(el);
      }
    });
    root.classList.add("pf-paged-ready");return pages.length;
  }catch(e){
    root.classList.remove("pf-paged-stage","pf-paged-ready");root.replaceChildren(original);throw e;
  }
}

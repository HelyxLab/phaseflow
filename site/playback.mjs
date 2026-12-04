/** Monotonic playhead helpers. Same-time normalized operations are applied as one visible instant. */
export const eventMs=e=>Number(e.timeUs)/1000;
export function positionAt(events,elapsedMs){
  let lo=0,hi=events.length;
  while(lo<hi){const m=(lo+hi)>>1;if(eventMs(events[m])<=elapsedMs)lo=m+1;else hi=m;}
  return lo;
}
export function adjacentEvent(events,elapsedMs,direction){
  const i=positionAt(events,elapsedMs);
  if(direction>0)return i<events.length?eventMs(events[i]):elapsedMs;
  if(i===0)return 0;
  const current=eventMs(events[i-1]);
  if(elapsedMs>current)return current;
  let first=i-1;
  while(first>0&&eventMs(events[first-1])===current)first--;
  return first>0?eventMs(events[first-1]):0;
}

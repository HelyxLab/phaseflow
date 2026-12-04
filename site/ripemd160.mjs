// Copyright 2010 The Go Authors. All rights reserved.
// Use of this source code is governed by a BSD-style
// license that can be found in licenses/Go-BSD-3-Clause.txt.

// RIPEMD-160 message schedules and rotations. This adapter only hashes the
// 32-byte SHA-256 digest used to derive a CometBFT secp256k1 address.
const leftWords = [
  0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,
  7,4,13,1,10,6,15,3,12,0,9,5,2,14,11,8,
  3,10,14,4,9,15,8,1,2,7,0,6,13,11,5,12,
  1,9,11,10,0,8,12,4,13,3,7,15,14,5,6,2,
  4,0,5,9,7,12,2,10,14,1,3,8,11,6,15,13,
];
const rightWords = [
  5,14,7,0,9,2,11,4,13,6,15,8,1,10,3,12,
  6,11,3,7,0,13,5,10,14,15,8,12,4,9,1,2,
  15,5,1,3,7,14,6,9,11,8,12,2,10,0,4,13,
  8,6,4,1,3,11,15,0,5,12,2,13,9,7,10,14,
  12,15,10,4,1,5,8,7,6,2,13,14,0,3,9,11,
];
const leftRotations = [
  11,14,15,12,5,8,7,9,11,13,14,15,6,7,9,8,
  7,6,8,13,11,9,7,15,7,12,15,9,11,7,13,12,
  11,13,6,7,14,9,13,15,14,8,13,6,5,12,7,5,
  11,12,14,15,14,15,9,8,9,14,5,6,8,6,5,12,
  9,15,5,11,6,8,13,12,5,12,13,14,11,8,5,6,
];
const rightRotations = [
  8,9,9,11,13,15,15,5,7,7,8,11,14,14,12,6,
  9,13,15,7,12,8,9,11,7,7,12,7,6,15,13,11,
  9,7,15,11,8,6,6,14,12,13,5,14,13,13,7,5,
  15,5,8,11,14,14,6,14,6,9,12,9,12,5,15,8,
  8,5,12,9,12,5,14,6,8,13,6,5,15,13,11,11,
];
const leftConstants = [0,0x5a827999,0x6ed9eba1,0x8f1bbcdc,0xa953fd4e];
const rightConstants = [0x50a28be6,0x5c4dd124,0x6d703ef3,0x7a6d76e9,0];
const initial = [0x67452301,0xefcdab89,0x98badcfe,0x10325476,0xc3d2e1f0];
const mix = [
  (b,c,d)=>b^c^d,
  (b,c,d)=>(b&c)|(~b&d),
  (b,c,d)=>(b|~c)^d,
  (b,c,d)=>(b&d)|(c&~d),
  (b,c,d)=>b^(c|~d),
];
const rotate=(value,shift)=>(value<<shift)|(value>>>(32-shift));

function line(words,schedule,rotations,constants,functions){
  let [a,b,c,d,e]=initial;
  for(let i=0;i<80;i++){
    const round=i>>>4;
    const sum=a+functions[round](b,c,d)+words[schedule[i]]+constants[round];
    [a,b,c,d,e]=[e,(rotate(sum,rotations[i])+e)>>>0,b,rotate(c,10),d];
  }
  return [a,b,c,d,e];
}

export function ripemd160OfSha256(digest){
  if(digest.length!==32)throw new RangeError("Expected 32 SHA-256 digest bytes.");
  const padded=new Uint8Array(64);
  padded.set(digest);
  padded[32]=0x80;
  const message=new DataView(padded.buffer);
  message.setUint32(56,256,true);
  const words=Array.from({length:16},(_,i)=>message.getUint32(i*4,true));
  const left=line(words,leftWords,leftRotations,leftConstants,mix);
  const right=line(words,rightWords,rightRotations,rightConstants,[...mix].reverse());
  const result=new Uint8Array(20), view=new DataView(result.buffer);
  for(let i=0;i<5;i++)view.setUint32(i*4,initial[(i+1)%5]+left[(i+2)%5]+right[(i+3)%5],true);
  return result;
}

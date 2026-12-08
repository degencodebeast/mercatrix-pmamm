// Read-only traction counter for Mercatrix on the pm-AMM (devnet). Usage: node traction.cjs [--rpc=public]
// Uses public devnet RPC (no key needed). Caches parsed txs in .traction-cache.json next to this file.
const fs=require('fs'),path=require('path');
const K=path.join(__dirname,'../../keeper');
const {PmAmmClient}=require(K+'/node_modules/@pm-amm/sdk');
const {Connection,PublicKey}=require(K+'/node_modules/@solana/web3.js');
const bs58=require(K+'/node_modules/bs58');
const PROG='GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y',MINT='3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ';
const W={keeper:'GiZSLY23r4jmQkrceyzXT2q6ZpZ9a4TUj2n3gE9HczRN',sponsor:'GSSnrGiLax2zufdHnMVLa2o6EKyo1MP1qfkBoLXZCP2q',trader:'Bd1RKCC4XGZ7orvM6W4z6F4CYzgcKHvVMr7qCDpf789z',vps:'MAkK2jMKrCufRLkUWPTpjpLWT4Z4hxwjDBnZ9hnDp6E',localKeeper:'8zh6h8zbE9MJHT6vgEqGb1iY2HH9uj8Duh7RzdxzEkDm'};
const TODAY=Date.UTC(2026,11,8)/1000;
const conn=new Connection('https://api.devnet.solana.com','confirmed');
const c=PmAmmClient.readOnly(conn,new PublicKey(PROG),new PublicKey(MINT));
const idl=c.program.idl,coder=c.program.coder.instruction;
const CP=path.join(__dirname,'.traction-cache.json');const cache=fs.existsSync(CP)?JSON.parse(fs.readFileSync(CP)):{};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function rpc(fn){for(let i=0;i<8;i++){try{return await fn()}catch(e){await sleep(1500*(i+1))}}throw new Error('rpc failed')}
async function allSigs(addr){let out=[],before;for(;;){const r=await rpc(()=>conn.getSignaturesForAddress(new PublicKey(addr),{limit:1000,before}));await sleep(250);out.push(...r);if(r.length<1000)break;before=r[r.length-1].signature}return out}
const accIdx=n=>idl.instructions.find(i=>i.name===n).accounts.map(a=>a.name);
async function parseTx(sig){
 if(cache[sig])return cache[sig];
 const tx=await rpc(()=>conn.getTransaction(sig,{maxSupportedTransactionVersion:0,commitment:'confirmed'}));await sleep(200);
 if(!tx){return cache[sig]={missing:1}}
 const m=tx.transaction.message,keys=m.getAccountKeys({accountKeysFromLookups:tx.meta.loadedAddresses}).keySegments().flat().map(k=>k.toBase58());
 const rec={t:tx.blockTime,ok:!tx.meta.err,fee_payer:keys[0],ixs:[],sol:[]};
 const tb=(arr)=>{const o={};for(const b of arr||[])if(b.mint===MINT)o[b.accountIndex]=Number(b.uiTokenAmount.amount);return o};
 const pre=tb(tx.meta.preTokenBalances),post=tb(tx.meta.postTokenBalances);
 const delta=k=>{const i=keys.indexOf(k);return i<0?0:(post[i]||0)-(pre[i]||0)};
 for(const ix of m.compiledInstructions){const pid=keys[ix.programIdIndex];
  if(pid==='11111111111111111111111111111111'){const d=Buffer.from(ix.data);if(d.length>=12&&d.readUInt32LE(0)===2)rec.sol.push({from:keys[ix.accountKeyIndexes[0]],to:keys[ix.accountKeyIndexes[1]],lamports:Number(d.readBigUInt64LE(4))})}
  if(pid!==PROG)continue;
  let dec;try{dec=coder.decode(Buffer.from(ix.data))}catch{continue}
  const names=accIdx(dec.name),a={};names.forEach((n,i)=>a[n]=keys[ix.accountKeyIndexes[i]]);
  const o={name:dec.name,signer:a.signer||a.authority||a.payer,market:a.market};
  if(dec.name==='swap'){const d=dec.data;o.direction=JSON.stringify(d.direction);o.amountIn=d.amountIn?.toString();
   o.daoFee=delta(a.daoUsdc);o.creatorUsdc=a.creatorUsdc;o.creatorFee=a.creatorUsdc?delta(a.creatorUsdc):0;o.vaultDelta=delta(a.vault)}
  if(dec.name==='depositLiquidity'){o.amount=dec.data.amount?.toString();o.vaultDelta=delta(a.vault)}
  rec.ixs.push(o)}
 return cache[sig]=rec}
const save=()=>fs.writeFileSync(CP,JSON.stringify(cache));
const day=t=>new Date(t*1000).toISOString().slice(0,10);
(async()=>{
 const out={asOf:new Date().toISOString(),rpc:'public devnet',wallets:W,notes:[]};
 // 1. sponsor drips -> burners
 const ssigs=await allSigs(W.sponsor);out.sponsor_sigs_found=ssigs.length;
 const drips=[];const known=new Set(Object.values(W));
 for(const s of ssigs){if(s.err)continue;const r=await parseTx(s.signature);for(const t of r.sol||[])if(t.from===W.sponsor&&!known.has(t.to))drips.push({to:t.to,t:r.t,sig:s.signature})}
 save();
 const burners=new Set(drips.map(d=>d.to));
 out.airdrop={drip_txs:drips.length,distinct_wallets_funded:burners.size,first:drips.length?new Date(Math.min(...drips.map(d=>d.t))*1000).toISOString():null,today_wallets:new Set(drips.filter(d=>d.t>=TODAY).map(d=>d.to)).size};
 // 2. markets
 const mk=await rpc(()=>c.fetchAllMarkets(443));out.total_markets_on_program=mk.length;
 const grp={};for(const w of Object.keys(W))grp[W[w]]=w;for(const b of burners)grp[b]='burner';
 const mine=mk.filter(x=>grp[x.account.authority.toBase58()]);
 const by=(f)=>{const r={};for(const x of mine){const g=grp[x.account.authority.toBase58()];if(!f(x))continue;r[g]=(r[g]||0)+1}r.total=Object.values(r).reduce((a,b)=>a+b,0);return r};
 const st=x=>Number(x.account.startTs);
 out.markets_created={all_time:by(()=>true),today:by(x=>st(x)>=TODAY)};
 out.markets_resolved_flag={all_time:by(x=>x.account.resolved)};
 const myMarkets=new Set(mine.map(x=>x.publicKey.toBase58()));
 // 3. txs on those markets
 const seen=new Map(); // sig -> tx rec
 let i=0;for(const mpk of myMarkets){const sg=await allSigs(mpk);for(const s of sg)if(!s.err&&!seen.has(s.signature))seen.set(s.signature,null);if(++i%10===0)console.error('markets',i,'/',myMarkets.size,seen.size)}
 for(const sig of seen.keys())seen.set(sig,await parseTx(sig));save();
 // 4. wallet-side history (scanner trades into any market)
 const actors=[...Object.values(W),...burners];const walletSigs=new Set();
 for(const w of actors){for(const s of await allSigs(w)){if(!s.err){walletSigs.add(s.signature)}}}
 out.actor_wallets_scanned=actors.length;
 for(const sig of walletSigs)if(!seen.has(sig))seen.set(sig,await parseTx(sig));save();
 // aggregate
 const act=new Set(actors);const rows=[];
 for(const [sig,r] of seen){if(!r||!r.ok)continue;for(const ix of r.ixs)rows.push({sig,t:r.t,...ix})}
 const swaps=rows.filter(r=>r.name==='swap');
 const usd=r=>Math.max(r.daoFee||0,0)*100; // dao gets 1% of USDC leg => gross leg = dao*100
 const fee=r=>(r.daoFee||0)+(r.creatorFee||0);
 const agg=(rs)=>({swaps:rs.length,usdc_swaps:rs.filter(r=>r.daoFee>0).length,volume_mUSDC:+(rs.reduce((a,r)=>a+usd(r),0)/1e6).toFixed(2),fees_mUSDC:+(rs.reduce((a,r)=>a+r.daoFee*2,0)/1e6).toFixed(4),wallets:new Set(rs.map(r=>r.signer)).size});
 const into=swaps.filter(r=>myMarkets.has(r.market));
 const byMe=swaps.filter(r=>act.has(r.signer));
 const td=rs=>rs.filter(r=>r.t>=TODAY);
 out.swaps_into_mercatrix_markets={all_time:agg(into),today:agg(td(into)),by_third_parties_all_time:agg(into.filter(r=>!act.has(r.signer))),by_burner_wallets:agg(into.filter(r=>burners.has(r.signer)))};
 out.swaps_by_mercatrix_or_burner_any_market={all_time:agg(byMe),today:agg(td(byMe)),by_role:Object.fromEntries(Object.keys({...W,burner:1}).map(k=>[k,agg(byMe.filter(r=>(grp[r.signer]||'')===k))]))};
 out.distinct_traders_of_mercatrix_markets={all_time:new Set(into.map(r=>r.signer)).size,today:new Set(td(into).map(r=>r.signer)).size,non_mercatrix:new Set(into.filter(r=>!act.has(r.signer)).map(r=>r.signer)).size};
 // resolves
 const res=rows.filter(r=>r.name==='resolveMarket'&&myMarkets.has(r.market));
 out.resolve_txs_on_mercatrix_markets={all_time:res.length,distinct_markets:new Set(res.map(r=>r.market)).size,today:new Set(td(res).map(r=>r.market)).size};
 // LP deposits
 const dep=rows.filter(r=>r.name==='depositLiquidity');
 const third=dep.filter(r=>myMarkets.has(r.market)&&!act.has(r.signer));
 out.lp_deposits={on_mercatrix_markets_all:dep.filter(r=>myMarkets.has(r.market)).length,third_party:third.map(r=>({signer:r.signer.slice(0,6)+'...',market:r.market.slice(0,6)+'...',mUSDC:+((r.vaultDelta||0)/1e6).toFixed(2),date:day(r.t)}))};
 out.by_day_swaps_into_markets=Object.fromEntries(Object.entries(into.reduce((a,r)=>{const d=day(r.t);a[d]=(a[d]||0)+1;return a},{})).sort());
 out.notes=['users = distinct signing wallets, not people','dao fee delta x2 = total 2% fee; volume = dao fee x100 (USDC legs only; YES<->NO swaps are free and add 0 volume)','history via public devnet RPC: full only if node retains signatures; markets/resolved flag from live account state','markets_created counted by on-chain authority = Mercatrix wallet or sponsor-funded burner; burner list only includes SOL transfers from sponsor found in its signature history'];
 console.log(JSON.stringify(out,null,1));
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});

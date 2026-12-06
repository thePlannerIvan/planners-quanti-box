#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadRows, parseArgs } from './lib/data.mjs';
import { moduleScript } from './lib/planners-modules.mjs';

const VALID_PROVENANCE=new Set(['primary','secondary','press','summary']);
const args=parseArgs(process.argv.slice(2));if(!args._.length||!args.output){console.error('Usage: node normalize_data.mjs INPUT [INPUT ...] --output normalized-dataset.jsonl [--manifest dataset-manifest.json] [--source-snapshot PROFILE_SHA256] [--table-id observations] [--observation-unit record] [--sheet 0] [--entity-key noteId] [--canonical-policy keep-all|first|group-entity] [--source-index source-index.json] --provenance primary|secondary|press|summary [--coverage-status full|partial|sampled|excluded|unread] [--coverage-scope ...] [--coverage-reason ...] [--impact ...] [--blind-spots blind-spots.json]');process.exit(2)}
try{
  const coverageStatus=args['coverage-status']??'full';
  if(!['full','partial','sampled','excluded','unread'].includes(coverageStatus))throw new Error('--coverage-status must be full, partial, sampled, excluded, or unread.');
  const provenance=typeof args.provenance==='string'?args.provenance.trim():undefined;
  if(args.provenance===true)throw new Error('--provenance requires a value: primary | secondary | press | summary.');
  if(provenance!==undefined){if(!VALID_PROVENANCE.has(provenance))throw new Error(`Invalid --provenance "${provenance}"; must be primary, secondary, press, or summary.`)}
  else if(coverageStatus!=='unread')throw new Error('--provenance is required (primary | secondary | press | summary) when --coverage-status != unread; cannot silently default to primary.');
  if((coverageStatus==='partial'||coverageStatus==='sampled')&&!String(args['coverage-scope']||'').trim())throw new Error(`--coverage-scope is required when --coverage-status is ${coverageStatus}.`);
  const inputs=args._.map(value=>path.resolve(value)),sources=inputs.map((input,source_index)=>{const rows=loadRows(input,{sheet:args.sheet??0}),hash=crypto.createHash('sha256').update(fs.readFileSync(input)).digest('hex');return {input,rows,hash,bytes:fs.statSync(input).size,source_index,source_group:path.basename(input,path.extname(input))}});
  if(sources.some(s=>!s.rows.length))throw new Error('Every input must contain at least one row.');
  const seen=new Set(),normalized=sources.flatMap(source=>source.rows.map((row,index)=>{const clean=Object.fromEntries(Object.entries(row).map(([k,v])=>[String(k).trim(),typeof v==='string'?v.trim():v]));const base=`${source.source_index}:${source.hash}:${args.sheet??0}:${index+1}`,rowId=`r_${crypto.createHash('sha256').update(base).digest('hex').slice(0,16)}`;if(seen.has(rowId))throw new Error(`Duplicate row_id ${rowId}`);seen.add(rowId);return {row_id:rowId,source_file:source.input,source_group:source.source_group,source_row:index+2,...clean}}));
  const entityKey=args['entity-key'],policy=args['canonical-policy']??'keep-all';if(!['keep-all','first','group-entity'].includes(policy))throw new Error('canonical-policy must be keep-all, first, or group-entity.');
  const duplicateSummary={entity_key:entityKey??null,policy,total_rows:normalized.length,unique_entities:null,duplicate_rows:0};
  if(entityKey){const counts=new Map();for(const row of normalized){const id=String(row[entityKey]??'').trim();if(!id)continue;counts.set(id,(counts.get(id)??0)+1)}duplicateSummary.unique_entities=counts.size;duplicateSummary.duplicate_rows=[...counts.values()].reduce((n,c)=>n+Math.max(0,c-1),0);const canonicalSeen=new Set();for(const row of normalized){const id=String(row[entityKey]??'').trim(),key=policy==='group-entity'?`${row.source_group}\u0000${id}`:id;row.duplicate_entity=id?((counts.get(id)??0)>1):false;row.canonical_sample=policy==='keep-all'||!id||!canonicalSeen.has(key);if(id)canonicalSeen.add(key)}}else for(const row of normalized)row.canonical_sample=true;
  const out=path.resolve(args.output);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,normalized.map(r=>JSON.stringify(r)).join('\n')+'\n','utf8');
  const combinedHash=crypto.createHash('sha256').update(sources.map(s=>`${s.source_index}:${s.input}:${s.hash}`).join('\n')).digest('hex'),outputHash=crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
  const audit={schema_version:'1.1',inputs:sources.map(({input,hash,bytes,source_index,source_group,rows})=>({input,snapshot_sha256:hash,bytes,source_index,source_group,row_count:rows.length})),combined_snapshot_sha256:combinedHash,sheet:args.sheet??0,row_count:normalized.length,row_id_rule:'sha256(source_index:source_hash:sheet:data_row_index)[0:16]',duplicate_summary:duplicateSummary,canonical_sample_rule:policy,output:out,generated_at:new Date().toISOString()};fs.writeFileSync(`${out}.audit.json`,JSON.stringify(audit,null,2)+'\n','utf8');
  const sourceSnapshot=args['source-snapshot']??combinedHash;if(!/^[a-f0-9]{64}$/.test(sourceSnapshot))throw new Error('--source-snapshot must be a 64-character lowercase SHA-256.');
  const manifestPath=path.resolve(args.manifest??path.join(path.dirname(out),'dataset-manifest.json'));fs.mkdirSync(path.dirname(manifestPath),{recursive:true});
  const manifest={schema_version:'1.0',source_snapshot_sha256:sourceSnapshot,tables:[{table_id:args['table-id']??'observations',path:path.relative(path.dirname(manifestPath),out)||path.basename(out),sha256:outputHash,row_count:normalized.length,observation_unit:args['observation-unit']??'record'}]};fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n','utf8');
  // 来源索引 = 文件级账目（哈希 / 字节 / 覆盖 / 锚点）；由公共底座 planners-fact-check 的 source-index.mjs 唯一写入与校验。
  const indexPath=path.resolve(args['source-index']??path.join(path.dirname(manifestPath),'source-index.json'));
  const indexDir=path.dirname(indexPath),cwd=process.cwd();fs.mkdirSync(indexDir,{recursive:true});
  const toPosix=value=>value.split(path.sep).join('/');
  // source_root 是「相对索引文件所在目录」的路径；origin.path 再相对它解析。
  const sourceRoot=toPosix(path.relative(indexDir,cwd))||'.';
  const slug=value=>path.basename(value,path.extname(value)).toLowerCase().replace(/[^a-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40)||'file';
  let cursor=0;
  const absBySourceId=new Map();
  const pendingSources=sources.map(source=>{
    const start=cursor+1;cursor+=source.rows.length;
    const pathHash=crypto.createHash('sha1').update(source.input).digest('hex').slice(0,6);
    const sourceId=`src-${slug(source.input)}-${pathHash}`;
    absBySourceId.set(sourceId,source.input);
    return {
      source_id:sourceId,
      originPath:toPosix(path.relative(cwd,source.input)),
      role:args['source-role']??`${source.source_group}（规范化输入）`,
      auditPath:toPosix(path.relative(indexDir,out)),
      counts:{rows:source.rows.length},
      anchors:[{kind:'normalized-rows',value:`${start}-${cursor}`,note:'本输入在规范化表里的行区间'}]};
  });
  const blindSpots=[];
  // 盲区：coverage 不是 full 就必须逐条声明 {source_id, scope, reason, impact}，缺一条就不写盘。
  if(coverageStatus!=='full'){
    const blindFile=args['blind-spots'];
    const blindDir=blindFile?path.dirname(path.resolve(String(blindFile))):cwd;
    let declared=[];
    if(blindFile){try{declared=JSON.parse(fs.readFileSync(path.resolve(String(blindFile)),'utf8'))}catch(error){console.error(`--blind-spots 无法读取或不是合法 JSON：${error.message}`);process.exit(2)}}
    if(!Array.isArray(declared))declared=[];
    const missing=[];
    const matchesInput=(candidate,absInput)=>Boolean(candidate)&&(path.resolve(cwd,String(candidate))===absInput||path.resolve(blindDir,String(candidate))===absInput);
    for(const source of pendingSources){
      const absInput=absBySourceId.get(source.source_id);
      const hit=declared.find(entry=>entry&&(entry.source_id===source.source_id||entry.input===source.originPath||matchesInput(entry.input,absInput)));
      const scope=String(hit?.scope??'').trim();
      const reason=String(hit?.reason??'').trim();
      const impact=String(hit?.impact??'').trim();
      if(!hit||!scope||!reason||!impact){missing.push(source.originPath);continue}
      blindSpots.push({source_id:source.source_id,scope,reason,impact});
    }
    if(missing.length){
      console.error(`coverage-status 是 ${coverageStatus}，这些输入必须在 --blind-spots 文件里逐条写齐 scope、reason 与 impact：`);
      for(const item of missing)console.error(`  - ${item}`);
      console.error('写法：[{"input": "<输入文件路径>", "scope": "缺的是哪部分", "reason": "没读到什么、为什么", "impact": "会让哪些判断不成立"}]');
      console.error('source-index 未写盘。');
      process.exit(1);
    }
  }
  const sourceIndexCli=moduleScript('planners-fact-check','scripts/source-index.mjs');
  const runSourceIndex=(cliArgs)=>{const res=spawnSync(process.execPath,[sourceIndexCli,...cliArgs],{encoding:'utf8',maxBuffer:16*1024*1024});if(res.status!==0)throw new Error(`source-index CLI failed (${cliArgs[0]}): ${(res.stderr||res.stdout||'').trim()}`)};
  runSourceIndex(['init',indexPath,'--source-root',sourceRoot]);
  for(const source of pendingSources){
    const regArgs=[
      'register',indexPath,
      '--id',source.source_id,
      '--path',source.originPath,
      '--kind','workbook',
      '--role',source.role,
      ...(provenance?['--provenance',provenance]:[]),
      '--mode','normalized_table',
      '--audit-path',source.auditPath,
      '--audit-method','normalize_data.mjs',
      '--snapshot-sha256',sourceSnapshot,
      '--coverage',coverageStatus,
      ...(args['coverage-scope']!=null?['--scope',String(args['coverage-scope'])]:[]),
      ...(args['coverage-reason']!=null?['--reason',String(args['coverage-reason'])]:[]),
      ...(args.impact!=null?['--impact',String(args.impact)]:[]),
      '--counts',JSON.stringify(source.counts),
      '--analysis-unit',args['observation-unit']??'record',
      '--anchors',JSON.stringify(source.anchors),
      '--conflicts','[]',
      '--notes','',
    ];
    runSourceIndex(regArgs);
  }
  for(const spot of blindSpots){
    runSourceIndex(['blind-spot',indexPath,'--source-id',spot.source_id,'--scope',spot.scope,'--reason',spot.reason,'--impact',spot.impact]);
  }
  runSourceIndex(['stamp',indexPath]);
  console.log(`Normalized ${normalized.length} rows from ${sources.length} input(s); canonical policy=${policy}, duplicate rows=${duplicateSummary.duplicate_rows} -> ${out}; manifest -> ${manifestPath}; source-index -> ${indexPath}`);
}catch(error){console.error(error.message);process.exit(1)}

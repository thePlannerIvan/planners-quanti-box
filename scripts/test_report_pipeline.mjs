#!/usr/bin/env node
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {moduleScript} from './lib/planners-modules.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url))),runDir=fs.mkdtempSync(path.join(os.tmpdir(),'quanti-report-test-')),fx=n=>path.join(root,'evals/fixtures',n);
const run=(script,args,expected=0)=>{const r=spawnSync(process.execPath,[path.join(root,'scripts',script),...args],{encoding:'utf8'});if(r.status!==expected){process.stderr.write(r.stdout+r.stderr);throw new Error(`${script} returned ${r.status}; expected ${expected}`)}return r;};
try{
  const smokeResults=JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'),'utf8'));
  const profile={schema_version:'1.1',input:'fixture',snapshot:{sha256:smokeResults.input.data_snapshot_sha256,bytes:0},row_count:8,column_count:2,columns:[{name:'channel',non_null:8,missing:0,inferred_type:'string'}]};fs.writeFileSync(path.join(runDir,'data-profile.json'),JSON.stringify(profile));
  const copies=[['smoke-execution-brief.json','execution-brief.json'],['smoke-analysis-results.json','analysis-results.json'],['smoke-findings-ledger.json','findings-ledger.json'],['smoke-judgment-ledger.json','judgment-ledger.json'],['smoke-report-spec.json','report-spec.json']];for(const [a,b] of copies)fs.copyFileSync(fx(a),path.join(runDir,b));
  run('validate_run.mjs',[runDir,'--stage','design']);run('validate_run.mjs',[runDir,'--stage','preflight']);run('render_run.mjs',[runDir]);run('validate_run.mjs',[runDir,'--stage','final']);
  const html=fs.readFileSync(path.join(runDir,'analysis-report.html'),'utf8'),md=fs.readFileSync(path.join(runDir,'analysis-report.md'),'utf8');if(!html.includes('chart-reading-guide')||!html.includes('data-finding-id="scale-finding"')||!md.includes('怎么看：'))throw new Error('Unified rendering failed');
  const bad=JSON.parse(fs.readFileSync(fx('smoke-findings-ledger.json'),'utf8'));bad.findings[0].result_refs=['missing-result'];fs.writeFileSync(path.join(runDir,'findings-ledger.json'),JSON.stringify(bad));run('validate_run.mjs',[runDir,'--stage','preflight'],1);
  fs.copyFileSync(fx('smoke-findings-ledger.json'),path.join(runDir,'findings-ledger.json'));run('render_run.mjs',[runDir]);run('validate_run.mjs',[runDir,'--stage','final']);
  // Nested non-existent output & markdown parent directories must be created before rendering.
  const nestedHtml=path.join(runDir,'nested/html/analysis-report.html'),nestedMd=path.join(runDir,'nested/md/analysis-report.md');
  run('render_report.mjs',[path.join(runDir,'report-spec.json'),'--results',path.join(runDir,'analysis-results.json'),'--findings',path.join(runDir,'findings-ledger.json'),'--judgments',path.join(runDir,'judgment-ledger.json'),'--brief',path.join(runDir,'execution-brief.json'),'--output',nestedHtml,'--markdown',nestedMd]);
  if(!fs.existsSync(nestedHtml)||!fs.existsSync(nestedMd))throw new Error('Nested output directory creation failed');
  const classBrief=JSON.parse(fs.readFileSync(fx('smoke-execution-brief.json'),'utf8'));classBrief.method_plan.secondary_methods=['segmentation-classification'];const briefText=JSON.stringify(classBrief);fs.writeFileSync(path.join(runDir,'execution-brief.json'),briefText);const crypto=await import('node:crypto'),briefHash=crypto.createHash('sha256').update(briefText).digest('hex');const classResults=JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'),'utf8'));classResults.input.execution_brief_sha256=briefHash;fs.writeFileSync(path.join(runDir,'analysis-results.json'),JSON.stringify(classResults));run('validate_run.mjs',[runDir,'--stage','preflight'],1);
  const audit={schema_version:'1.0',sample_plan:'每类边界与随机样本',first_review:[{class_id:'a',sample_size:5,error_count:1,notes:'一次复核'}],second_review:[{class_id:'a',sample_size:5,error_count:0,notes:'二次复核'}],disagreements:['一条边界样本'],revision_impact:'修正规则后规模变化有限',status:'exploratory'};fs.writeFileSync(path.join(runDir,'classification-audit.json'),JSON.stringify(audit));run('validate_run.mjs',[runDir,'--stage','preflight'],1);
  fs.copyFileSync(fx('smoke-execution-brief.json'),path.join(runDir,'execution-brief.json'));
  fs.copyFileSync(fx('smoke-analysis-results.json'),path.join(runDir,'analysis-results.json'));
  fs.rmSync(path.join(runDir,'classification-audit.json'),{force:true});

  // normalize_data + source-index/2.1.0 + anti-laundering + non-full blind_spots regression
  const normDir=fs.mkdtempSync(path.join(os.tmpdir(),'quanti-norm-test-'));
  try{
    const smokeCsv=fx('smoke-data.csv');
    const sourceIndexValidator=moduleScript('planners-fact-check','scripts/validate-source-index.mjs');
    const modCheck=spawnSync(process.execPath,[path.join(root,'scripts/lib/planners-modules.mjs'),'--check'],{encoding:'utf8'});
    if(modCheck.status!==0||!modCheck.stdout.includes('✓ planners-fact-check →')||modCheck.stdout.includes('planners-source-index'))throw new Error(`planners-modules --check failed:\n${modCheck.stdout}`);
    const assertSourceIndexValid=(idxPath)=>{
      const res=spawnSync(process.execPath,[sourceIndexValidator,idxPath],{encoding:'utf8'});
      if(res.status!==0)throw new Error(`validate-source-index failed: ${res.stdout}\n${res.stderr}`);
    };
    // 1) Missing or invalid --provenance must be rejected (no silent defaulting to primary)
    run('normalize_data.mjs',[smokeCsv,'--output',path.join(normDir,'missing-prov.jsonl')],1);
    run('normalize_data.mjs',[smokeCsv,'--output',path.join(normDir,'bad-prov.jsonl'),'--provenance','derived'],1);
    // 2) Full coverage with explicit --provenance primary produces 2.1.0
    const fullIdx=path.join(normDir,'full-source-index.json');
    run('normalize_data.mjs',[smokeCsv,'--output',path.join(normDir,'full.jsonl'),'--manifest',path.join(normDir,'full-manifest.json'),'--source-index',fullIdx,'--provenance','primary']);
    const fullDoc=JSON.parse(fs.readFileSync(fullIdx,'utf8'));
    if(fullDoc.contract_version!=='source-index/2.1.0')throw new Error(`expected 2.1.0, got ${fullDoc.contract_version}`);
    if(fullDoc.sources[0]?.provenance!=='primary')throw new Error(`expected primary, got ${fullDoc.sources[0]?.provenance}`);
    if(!/^[a-f0-9]{64}$/.test(fullDoc.index_sha256||''))throw new Error(`expected stamped index_sha256, got ${fullDoc.index_sha256}`);
    assertSourceIndexValid(fullIdx);
    // 3) Legacy blind-spots missing scope/impact must fail
    const badBlindPath=path.join(normDir,'bad-blind.json');
    fs.writeFileSync(badBlindPath,JSON.stringify([{input:smokeCsv,reason:'缺少范围和影响',impact_if_incomplete:'旧字段不合规'}]));
    run('normalize_data.mjs',[smokeCsv,'--output',path.join(normDir,'bad-blind.jsonl'),'--provenance','primary','--coverage-status','partial','--coverage-scope','1月-2月','--blind-spots',badBlindPath],1);
    // 4) Valid partial + sampled blind_spots emit {source_id, scope, reason, impact} with zero impact_if_incomplete & pass standard validate_run
    for(const [status,prov,scopeRead,spotIn] of [
      ['partial','secondary','仅 1-2 月数据',{input:smokeCsv,scope:'3-4 月原始数据未纳入',reason:'按时间窗截断',impact:'季度趋势与 3 月异常均不可外推'}],
      ['sampled','press','每渠道抽样 2 月',{input:smokeCsv,scope:'其余月份样本未抽中',reason:'分层抽样控制样本量',impact:'总体汇总口径可能存在抽样偏差'}],
    ]){
      const subDir=path.join(normDir,`run-${status}`);fs.mkdirSync(subDir,{recursive:true});
      const blindPath=path.join(subDir,'blind.json');fs.writeFileSync(blindPath,JSON.stringify([spotIn]));
      const outJsonl=path.join(subDir,'normalized-dataset.jsonl');
      const idxPath=path.join(subDir,'source-index.json');
      const manifestPath=path.join(subDir,'dataset-manifest.json');
      run('normalize_data.mjs',[smokeCsv,'--output',outJsonl,'--manifest',manifestPath,'--source-index',idxPath,'--source-snapshot',profile.snapshot.sha256,'--provenance',prov,'--coverage-status',status,'--coverage-scope',scopeRead,'--blind-spots',blindPath]);
      const idx=JSON.parse(fs.readFileSync(idxPath,'utf8'));
      if(idx.contract_version!=='source-index/2.1.0')throw new Error(`${status}: expected 2.1.0`);
      if(idx.sources[0]?.provenance!==prov)throw new Error(`${status}: expected ${prov}`);
      const spot=idx.blind_spots?.[0];
      if(!spot||!spot.source_id||spot.scope!==spotIn.scope||spot.reason!==spotIn.reason||spot.impact!==spotIn.impact)throw new Error(`${status}: invalid blind_spot ${JSON.stringify(spot)}`);
      if('impact_if_incomplete' in spot)throw new Error(`${status}: blind_spots must not contain impact_if_incomplete`);
      assertSourceIndexValid(idxPath);

      // Verify standard-tier validate_run.mjs preflight accepts the normalized standard bundle
      fs.writeFileSync(path.join(subDir,'data-profile.json'),JSON.stringify(profile));
      const stdBrief=JSON.parse(fs.readFileSync(fx('smoke-execution-brief.json'),'utf8'));stdBrief.tier='standard';
      const stdBriefText=JSON.stringify(stdBrief);fs.writeFileSync(path.join(subDir,'execution-brief.json'),stdBriefText);
      const stdResults=JSON.parse(fs.readFileSync(fx('smoke-analysis-results.json'),'utf8'));
      stdResults.input.execution_brief_sha256=crypto.createHash('sha256').update(stdBriefText).digest('hex');
      stdResults.input.dataset_manifest_sha256=crypto.createHash('sha256').update(fs.readFileSync(manifestPath,'utf8')).digest('hex');
      fs.writeFileSync(path.join(subDir,'analysis-results.json'),JSON.stringify(stdResults));
      for(const [srcName,dstName] of [['smoke-findings-ledger.json','findings-ledger.json'],['smoke-judgment-ledger.json','judgment-ledger.json'],['smoke-report-spec.json','report-spec.json'],['smoke-relation-map.json','relation-map.json'],['smoke-analytical-views.json','analytical-views.json']]){
        fs.copyFileSync(fx(srcName),path.join(subDir,dstName));
      }
      run('validate_run.mjs',[subDir,'--stage','preflight']);
    }
  }finally{
    fs.rmSync(normDir,{recursive:true,force:true});
  }

  // Local report assembly & offline contract tests (zero dependency on planners-report-kit)
  const { CANONICAL_WATERMARK, assembleReport, validateReportHtml } = await import('./lib/report-assembly.mjs');
  const finalHtmlPath = path.join(runDir, 'analysis-report.html');
  const goodHtml = fs.readFileSync(finalHtmlPath, 'utf8');
  if (!goodHtml.includes(CANONICAL_WATERMARK)) {
    throw new Error(`rendered analysis-report.html missing canonical watermark ${CANONICAL_WATERMARK}`);
  }

  const tplDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quanti-tpl-test-'));
  try {
    const baseTemplate = fs.readFileSync(path.join(root, 'assets/report-shell.html'), 'utf8');
    const unresolvedTpl = path.join(tplDir, 'unresolved.html');
    const neverWrittenUnresolved = path.join(tplDir, 'never-unresolved.html');
    fs.writeFileSync(unresolvedTpl, baseTemplate.replace('</body>', '{{UNRESOLVED_SLOT}}</body>'));
    const rUnres = run('render_report.mjs', [path.join(runDir, 'report-spec.json'), '--results', path.join(runDir, 'analysis-results.json'), '--findings', path.join(runDir, 'findings-ledger.json'), '--judgments', path.join(runDir, 'judgment-ledger.json'), '--brief', path.join(runDir, 'execution-brief.json'), '--template', unresolvedTpl, '--output', neverWrittenUnresolved], 1);
    if (fs.existsSync(neverWrittenUnresolved)) throw new Error('render_report.mjs wrote file despite unresolved placeholder');
    if (!rUnres.stderr.includes('UNRESOLVED_SLOT')) throw new Error('render_report.mjs did not report UNRESOLVED_SLOT');

    const externalTpl = path.join(tplDir, 'external.html');
    const neverWrittenExternal = path.join(tplDir, 'never-external.html');
    fs.writeFileSync(externalTpl, baseTemplate.replace('</body>', '<script src="https://cdn.example.com/x.js"></script></body>'));
    run('render_report.mjs', [path.join(runDir, 'report-spec.json'), '--results', path.join(runDir, 'analysis-results.json'), '--findings', path.join(runDir, 'findings-ledger.json'), '--judgments', path.join(runDir, 'judgment-ledger.json'), '--brief', path.join(runDir, 'execution-brief.json'), '--template', externalTpl, '--output', neverWrittenExternal], 1);
    if (fs.existsSync(neverWrittenExternal)) throw new Error('render_report.mjs wrote file despite external dependency');

    const noSlotTpl = path.join(tplDir, 'no-slot.html');
    const noSlotOut = path.join(tplDir, 'no-slot-out.html');
    fs.writeFileSync(noSlotTpl, '<!doctype html><html><head><title>{{TITLE}}</title>{{REPORT_FINGERPRINTS}}<style>@media print{}</style></head><body><main><h1>{{TITLE}}</h1></main></body></html>');
    run('render_report.mjs', [path.join(runDir, 'report-spec.json'), '--results', path.join(runDir, 'analysis-results.json'), '--findings', path.join(runDir, 'findings-ledger.json'), '--judgments', path.join(runDir, 'judgment-ledger.json'), '--brief', path.join(runDir, 'execution-brief.json'), '--template', noSlotTpl, '--output', noSlotOut]);
    const noSlotHtml = fs.readFileSync(noSlotOut, 'utf8');
    if (!noSlotHtml.includes(CANONICAL_WATERMARK) || !noSlotHtml.includes('class="personal-watermark"')) {
      throw new Error('render_report.mjs did not inject fallback personal-watermark div when slot was absent');
    }

    const offlineMutations = [
      ['external_script', h => h.replace('</body>', '<script src="https://cdn.example.com/x.js"></script></body>')],
      ['external_stylesheet', h => h.replace('</body>', '<link rel="stylesheet" href="https://cdn.example.com/x.css"></body>')],
      ['css_import', h => h.replace('</style>', '@import url("https://cdn.example.com/font.css");</style>')],
      ['css_url', h => h.replace('</style>', '@font-face{src:url(https://fonts.example.com/x.woff2)}</style>')],
      ['external_iframe', h => h.replace('</body>', '<iframe src="https://cdn.example.com/frame"></iframe></body>')],
      ['missing_watermark', h => h.replaceAll(CANONICAL_WATERMARK, '某某人')],
      ['missing_print_style', h => h.replace(/@media\s+print\{[^}]*?(?:\{[^}]*\}[^}]*?)*\}/g, '')],
      ['unresolved_placeholders', h => h.replace('</body>', '{{LEFTOVER}}</body>')],
    ];
    for (const [expectedCode, mutate] of offlineMutations) {
      fs.writeFileSync(finalHtmlPath, mutate(goodHtml));
      const res = run('validate_run.mjs', [runDir, '--stage', 'final'], 1);
      if (!res.stdout.includes(expectedCode)) {
        throw new Error(`validate_run.mjs did not catch ${expectedCode}; stdout=${res.stdout}`);
      }
    }
    fs.writeFileSync(finalHtmlPath, goodHtml);
    run('validate_run.mjs', [runDir, '--stage', 'final']);

    // Direct seam tests: fallback watermark injection, $ literal preservation, --require, suspiciously_small
    const noSlotRes = assembleReport({
      frameHtml: '<!doctype html><html><head><style>@media print{}</style></head><body><main id="answer">{{REPORT_CONTENT}}</main></body></html>',
      contentHtml: '<p>Price $$100 &amp; $&amp;</p>',
    });
    if (!noSlotRes.valid || !noSlotRes.html.includes(CANONICAL_WATERMARK) || !noSlotRes.html.includes('Price $$100')) {
      throw new Error('assembleReport fallback watermark or literal $ handling failed');
    }
    const smallRes = validateReportHtml(noSlotRes.html, { requires: ['id="answer"', 'missing-marker'] });
    if (smallRes.valid || !smallRes.errors.some(e => e.code === 'missing_required_marker')) {
      throw new Error('validateReportHtml did not flag missing_required_marker');
    }
    if (!smallRes.warnings.some(w => w.code === 'suspiciously_small')) {
      throw new Error('validateReportHtml did not warn suspiciously_small for < 800 byte HTML');
    }
  } finally {
    fs.rmSync(tplDir, { recursive: true, force: true });
  }

  console.log(`PASS v3 pipeline (CP0 + canonical findings + preflight + render + final fingerprints + offline HTML contract)\nARTIFACT_DIR=${runDir}`);
}catch(error){fs.rmSync(runDir,{recursive:true,force:true});throw error}

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, expect, vi } from 'vitest';
import { agyModels, claudeModels, codexModels, modelCatalogReader } from '../src/console/modelCatalog.js';
import type { StudioConfig } from '../src/config.js';
import type { Account } from '../src/accounts.js';

it('filters hidden models and retains each CLI model effort list', () => {
  const page = codexModels({ data:[
    {model:'gpt-6.3-astra', supportedReasoningEfforts:[{reasoningEffort:'low'}, {reasoningEffort:'max'}]},
    {model:'hidden',hidden:true},{model:'invalid name'},
  ],nextCursor:'more' });
  expect(page).toEqual({models:[{id:'gpt-6.3-astra',label:'gpt-6.3-astra',efforts:['low','max']}],next:'more'});
  expect(claudeModels([{value:'sonnet',displayName:'Sonnet 5.5',supportsEffort:true,supportedEffortLevels:['medium']}]))
    .toEqual([{id:'sonnet',label:'Sonnet 5.5',efforts:['medium'],aliases:['claude-sonnet-5-5']}]);
  expect(agyModels('Info\ngemini-4-hydrogen-high\tHydrogen\n',['low'])).toEqual([{id:'gemini-4-hydrogen-high',label:'Hydrogen',efforts:['low']}]);
});

it('separates two logins of the same provider, deduplicates refresh, respects logout and never borrows another cache', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'picker-'));
  try {
    const base = {provider:'openai',kind:'subscription',label:'test',models:[]} as Account;
    const cfg = {version:1 as const,accounts:{first:{...base,home:'folder1'},second:{...base,home:'folder2'}}};
    const studio = {} as StudioConfig;
    const probe = vi.fn(async (a: Account) => [{id:'gpt-'+a.home,label:'Model',efforts:['medium']}]);
    const fetchModels = modelCatalogReader(dir,probe);
    const [actual] = await Promise.all([fetchModels(studio,cfg,{}),fetchModels(studio,cfg,{})]);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(actual.first?.models[0]?.id).toBe('gpt-folder1');
    expect(actual.second?.models[0]?.id).toBe('gpt-folder2');
    const offline = modelCatalogReader(dir,async () => { throw Error('offline'); });
    cfg.accounts.second.home = 'folder3';
    const reused = await offline(studio,cfg,{});
    expect(reused.first?.source).toBe('cache');
    expect(reused.second?.models).toEqual([]);
    expect((await offline(studio,cfg,{first:{kind:'not_logged_in',text:'signed out'}})).first?.models).toEqual([]);
    await fetchModels(studio,cfg,{},true);
    expect(probe).toHaveBeenCalledTimes(4);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

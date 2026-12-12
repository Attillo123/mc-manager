import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { FastifyRequest } from 'fastify'
import { sharedInput } from '../src/shared-http.js'
import { HttpFailure } from '../src/users.js'
test('shared DTOs match original Python for Unicode, union types and finite menus', () => {
  const vectors = [
    ['locate',{query_type:'structure',resource_id:'stronghold'}],['locate',{query_type:'poi',resource_id:'minecraft:home'}],
    ['locate',{query_type:'shell',resource_id:'stone'}],['locate',{query_type:1,resource_id:'stone'}],
    ['locate',{query_type:'biome',resource_id:'中文'}],['locate',{query_type:'biome',resource_id:'stone\n'}],
    ['locate',{query_type:'biome',resource_id:''}],['locate',{query_type:'biome',resource_id:'x'.repeat(129)}],
    ['member',{player:'Steve'}],['member',{player:'中文'}],['member',{player:'Steve\n'}],['member',{player:true}],
    ['rule',{value:true}],['rule',{value:1}],['rule',{value:0.25}],['rule',{value:'true'}],['rule',{value:null}],
    ['rule',{}],['rule',{value:false,extra:'unused'}],['locate',{}],['member',{}],
  ] as const
  const code = 'import json,sys;sys.path.insert(0,"backend");from app.schemas.stage4 import LocateRequest;from app.schemas.stage5 import RuleValueRequest,WhitelistMemberRequest;from pydantic import ValidationError\nresult=[]\nfor kind,body in json.load(sys.stdin):\n try: result.append({"ok": {"locate":LocateRequest,"rule":RuleValueRequest,"member":WhitelistMemberRequest}[kind].model_validate(body).model_dump()})\n except ValidationError as e: result.append({"error":[{k:v for k,v in row.items() if k in ("type","loc","msg")} for row in e.errors()]})\nprint(json.dumps(result,ensure_ascii=True))'
  const python = spawnSync('python',['-c',code],{cwd:fileURLToPath(new URL('../../',import.meta.url)),input:JSON.stringify(vectors),encoding:'utf8',env:{...process.env,PYTHONUTF8:'1'}})
  assert.equal(python.status,0,python.stderr)
  const actual = vectors.map(([kind,body]) => { try { return {ok:sharedInput({body} as FastifyRequest,kind)} } catch(error) { assert.ok(error instanceof HttpFailure);return {error:error.detail} } })
  const expected = JSON.parse(python.stdout).map((row: { error?: {loc:string[]}[] }) => row.error ? { error: row.error.map(issue => ({ ...issue, loc:['body',...issue.loc] })) } : row)
  assert.deepEqual(actual,expected)
})

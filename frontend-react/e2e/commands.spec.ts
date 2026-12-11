import {test,expect} from '@playwright/test'
test('Vue finite player message and teleport preserve confirmation and one request in preview/rollback',async({page})=>{
 test.skip(process.env.COMMANDS_CONTRACT!=='1','Only isolated Panel fixture may receive game commands')
 await page.goto('/players?server=1');await page.getByLabel('用户名',{exact:true}).fill('preview-admin');await page.getByLabel('密码',{exact:true}).fill('preview-only-password');await page.getByRole('button',{name:'登录',exact:true}).click()
 await expect(page.getByRole('heading',{name:'玩家管理',exact:true,level:2})).toBeVisible()
 await page.getByLabel('玩家名称',{exact:true}).fill('Steve');await page.getByLabel('私聊内容',{exact:true}).fill('中文 😀')
 const calls:string[]=[];page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/players/Steve/message'))calls.push(request.url())})
 page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'确认私聊',exact:true}).click();expect(calls).toHaveLength(0)
 page.once('dialog',dialog=>dialog.accept());const response=page.waitForResponse(response=>response.url().endsWith('/players/Steve/message')&&response.request().method()==='POST');await page.getByRole('button',{name:'确认私聊',exact:true}).click();expect((await response).status()).toBe(200);expect(calls).toHaveLength(1);await expect(page.getByRole('status').filter({hasText:'tell Steve 中文 😀'})).toBeVisible()
 await page.goto('/tools?server=1&player=Steve');await expect(page.getByRole('heading',{name:'管理工具',exact:true,level:2})).toBeVisible();await page.getByRole('button',{name:'传送',exact:true}).click();await page.getByLabel('目标玩家',{exact:true}).fill('Steve')
 for(const axis of ['x','y','z'])await page.getByLabel(axis,{exact:true}).fill('0')
 const sent=page.waitForResponse(response=>response.url().endsWith('/tools/teleport')&&response.request().method()==='POST');await page.getByRole('button',{name:'确认并发送',exact:true}).click();expect((await sent).status()).toBe(200);await expect(page.getByText('tp Steve 0 0 0',{exact:true})).toBeVisible()
})

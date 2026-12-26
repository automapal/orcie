// [Codex] Native role compatibility, member policy checks and optional sign-in.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseGateways } from "../../src/adapters/http/member-gateway.js";
import { openMemberRoles } from "../../src/adapters/member-roles.js";
import { startServer } from "../../src/adapters/http/server.js";

it("persists role presets without mutating existing accounts on a signup default change", () => {
  const dir = mkdtempSync(join(tmpdir(), "role-policy-"));
  let policy = openMemberRoles(dir, "w");
  try {
    const set = (op: string, id: string, extra = {}) => policy.change({op,id,version:policy.snapshot().version,...extra},["a"]);
    expect(set("save","native",{name:"Overwrite", permissions:[]})).toBe("invalid");
    expect(set("save","",{name:"Owner", permissions:[]})).toBe("invalid");
    expect(set("save","",{name:"Bad",permissions:["owner"]})).toBe("invalid");
    expect(set("save","",{name:"Coordinator", permissions:["room"]})).toBe("ok");
    const id = policy.snapshot().roles[1]!.id;
    expect(set("default",id)).toBe("ok");
    expect(policy.idFor("a")).toBe("native");
    expect(policy.allows("new","room")).toBe(true);
    expect(policy.allows("new","external")).toBe(false);
    expect(set("assign",id,{personId:"a"})).toBe("ok");
    expect(set("default","native")).toBe("ok");
    expect(set("delete",id)).toBe("in_use");
    policy.close();
    policy = openMemberRoles(dir,"w");
    expect(policy.idFor("a")).toBe(id);
    expect(set("assign","native",{personId:"a"})).toBe("ok");
    expect(set("delete",id)).toBe("ok");
  } finally {policy.close(); rmSync(dir,{recursive:true,force:true});}
});

it("enforces creation, ownership, delegation and DM sharing on existing browser sessions", async () => {
  const dir = mkdtempSync(join(tmpdir(),"role-members-"));
  const token = randomBytes(32).toString("base64url");
  const gateways = parseGateways(JSON.stringify([{id:"office",tokenHash:createHash("sha256").update(token).digest("hex"),
    rooms:["general"],post:true,login:{port:8787,label:"Login"},nativeGrants:true}]));
  const server = await startServer({port:0,dataDir:dir,memberRoles:true,memberGateways:gateways,hrProviderId:"fake",testLogin:true});
  try {
    const path = "/api/member-roles";
    const client = async (r: Response) => {
      expect(r.status).toBe(303);
      const cookie=r.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
      const session=await (await fetch(server.url+"/api/session",{headers:{cookie}})).json() as any;
      const call=(p=path,data?:unknown,method=data?"POST":"GET")=>fetch(server.url+p,{method,headers:{cookie,"x-csrf-token":session.csrfToken,"content-type":"application/json"},...(data?{body:JSON.stringify(data)}:{})});
      return {session,call,cookie,get:async()=>await (await call()).json() as any, act:(b:unknown)=>call(path,b)};
    };
    const owner=await client(await fetch(server.newSignInLink(),{redirect:"manual"}));
    const room=await (await owner.call("/api/rooms",{title:"Common",agentIds:[]})).json() as any;
    gateways[0]!.rooms=[room.id];
    const enter=async (name:string)=>{
      const grant=await fetch(server.url+"/api/member-gateway/offer",{method:"POST",headers:{
        authorization:"Bearer "+token,"x-orcie-subject":name,"x-orcie-display":Buffer.from(name).toString("base64url"),"x-orcie-rooms":room.id}});
      expect(grant.status).toBe(200);
      const {ticket}=await grant.json() as any;
      return client(await fetch(server.url+"/api/member-gateway/enter",{headers:{cookie:"orcie_handoff="+ticket},redirect:"manual"}));
    };
    const a=await enter("Alice"), b=await enter("Bob");
    expect(a.session.memberRoles).toBeUndefined();
    expect((await a.act({op:"external",name:"Bad"})).ok).toBe(false);
    const admin=async(op:string,id:string,extra={})=>owner.act({version:(await owner.get()).version,op,id,...extra});
    expect((await admin("assign","employee",{personId:a.session.personId})).ok).toBe(true);
    expect((await admin("assign","employee",{personId:b.session.personId})).ok).toBe(true);
    expect((await admin("assign","employee",{personId:owner.session.personId})).ok).toBe(false);
    expect((await owner.act({op:"default",id:"employee",version:1})).status).toBe(409);
    expect((await a.act({op:"default",id:"employee",version:3})).ok).toBe(false);
    expect((await a.call("/api/people")).ok).toBe(false);
    expect((await a.call("/api/agents/external",{name:"Direct"})).ok).toBe(false);
    expect((await fetch(server.url+path,{method:"POST",headers:{cookie:a.cookie,"content-type":"application/json"},body:"{}"})).ok).toBe(false);
    const create=await a.act({op:"external",name:"Outside"});
    expect(create.status).toBe(201);
    const {id:agentId,token:credential}=await create.json() as any;
    expect(credential).toBeTruthy();
    expect(JSON.stringify(await a.get())).not.toContain(credential);
    expect((await a.act({op:"room",title:"Mine",agentIds:[agentId]})).status).toBe(201);
    expect((await b.act({op:"room",title:"Not mine",agentIds:[agentId]})).ok).toBe(false);
    expect((await b.act({op:"rotate",agentId})).ok).toBe(false);
    expect((await a.act({op:"rotate",agentId})).ok).toBe(true);
    const share={op:"share",agentId,personId:b.session.personId};
    expect((await a.act(share)).ok).toBe(true);
    expect((await a.get()).agents[0].shared).toEqual([b.session.personId]);
    expect((await b.act({op:"rotate",agentId})).ok).toBe(false);
    expect((await b.act({op:"share",agentId,personId:a.session.personId})).ok).toBe(false);
    expect((await enter("Bob")).session.role).toBe("member");
    expect((await enter("Alice")).session.memberRoles).toBe("member");
    expect((await a.act({...share,op:"unshare"})).ok).toBe(true);
    expect((await a.act({...share,op:"unshare"})).ok).toBe(false);
    const hire=await a.call("/api/org/agents",{name:"Internal",reportsTo:"me"});
    expect(hire.status).toBe(201);
    const hired=await hire.json() as any;
    expect((await a.get()).managed.map((x:any)=>x.id)).toContain(hired.id);
    const profile="/api/org/agents/"+hired.id;
    expect((await b.call(profile,{role:"writer"},"PATCH")).ok).toBe(false);
    expect((await a.call(profile,{role:"writer"},"PATCH")).ok).toBe(true);
    const edit=(permissions:string[])=>admin("save","employee",{name:"Employee",permissions});
    expect((await edit([])).ok).toBe(true);
    expect((await a.get()).managed).toHaveLength(0);
    expect((await a.call(profile,{role:"writer"},"PATCH")).ok).toBe(false);
    expect((await a.call("/api/org/agents",{name:"Another",reportsTo:"me"})).ok).toBe(false);
    expect((await a.act({op:"room",title:"No",agentIds:[]})).ok).toBe(false);
    expect((await a.act({op:"external",name:"Another"})).ok).toBe(false);
    expect((await a.act(share)).ok).toBe(false);
    expect((await a.act({op:"rotate",agentId})).ok).toBe(false);
    expect((await edit(["assigned"])).ok).toBe(true);
    expect((await a.get()).managed).toHaveLength(0);
    const assign = {org:{managerPerson:b.session.personId}};
    const preview = await owner.call("/api/agents/"+hired.id,assign,"PATCH");
    expect(preview.status).toBe(409);
    const confirmAgents = (await preview.json() as any).agents.map((x:any)=>x.id);
    expect(confirmAgents).toContain(hired.id);
    expect((await owner.call("/api/agents/"+hired.id,{...assign,confirmAgents},"PATCH")).ok).toBe(true);
    expect((await b.get()).managed.map((x:any)=>x.id)).toContain(hired.id);
    expect((await edit(["own"])).ok).toBe(true);
    expect((await b.get()).managed).toHaveLength(0);
    expect((await a.get()).managed).toHaveLength(0);
  } finally {await server.stop();rmSync(dir,{recursive:true,force:true});}
});

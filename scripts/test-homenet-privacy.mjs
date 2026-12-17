// Runs both extension entry points and the features handler with synthetic data; no network.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const tick = () => new Promise((resolve) => setImmediate(resolve));

class Node {
  constructor(tag = 'div', text = '') {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.textContent = text;
    this.children = [];
    this.events = {};
  }
  append(...nodes) { nodes.forEach((node) => this.appendChild(node)); }
  appendChild(node) { this.children.push(node); node.parent = this; }
  descendants() { return this.children.flatMap((n) => [n, ...n.descendants()]); }
  querySelector(s) { return this.descendants().find((n) => n.className?.split(' ').includes(s.slice(1))); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this); }
  addEventListener(name, fn) { this.events[name] = fn; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 30, height: 15 }; }
  setAttribute() {}
  closest() { return null; }
  focus() {}
}
const vehicleText = 'New 2026 Nissan Rogue';
const heading = new Node('h1', vehicleText);
heading.getBoundingClientRect = () => ({ left: 0, top: 0, width: 30, height: 15 });
const body = new Node('body', 'NEARBY_SENTINEL');
body.innerText = vehicleText;
let interval, shortcut, optionsOpen = false;
const inputField = (value, title) => ({value, title, labels: [], getAttribute: () => null});
const row = {
  querySelectorAll(selector) {
    if (selector === 'input[type="checkbox"]') return [{}];
    if (selector === 'td, [role="cell"]') return [{textContent:'Inst.Option'}];
    if (selector.startsWith('input')) return [
      inputField('Premium Package', 'Description'), inputField('ROW_SENTINEL', 'Other')
    ];
    return [{textContent: 'P03', children: []}];
  }
};
const checkbox = {checked:true, closest: (sel) => sel.startsWith('tr,') ? row : null};
const unchecked = {checked:false, closest: () => { throw new Error('Read an unchecked option'); }};
const doc = {
  body,
  title: 'PAGE_TITLE_SENTINEL',
  nodeType: 9,
  defaultView: null,
  addEventListener() {},
  createElement: (tag) => new Node(tag),
  getSelection: () => ({
    rangeCount: 1, isCollapsed: false, toString: () => vehicleText,
    getRangeAt: () => ({commonAncestorContainer: heading, getBoundingClientRect: heading.getBoundingClientRect})
  }),
  querySelectorAll(s) {
    if (s === 'input, select, textarea') throw new Error('Read unrelated fields');
    if (s === 'input[type="checkbox"]' && optionsOpen) return [checkbox, unchecked];
    return [];
  }
};
const calls = [];
const chrome = { runtime: {
  onMessage: {addListener(fn) { shortcut = fn; }},
  sendMessage(msg, done) {
    calls.push(clone(msg));
    const ok = (data) => done({ok:true,data});
    if (msg.action === 'getStatus') return ok({signedIn:true,lastStoreId:2});
    if (msg.action === 'edmundsTrims') return ok({found:true,model:'Rogue',trim:'',
      url:'https://www.edmunds.com/nissan/rogue/2026/trims/',text:'Public trims'});
    if (msg.cacheOnly) return ok({miss:true});
    return ok({trim:msg.vehicle.trim,trimSource:'selection',features:['Adaptive Cruise'],
      installed:msg.installedOptions.length ? ['Adaptive Cruise'] : []});
  }
}};
const context = {Node:{ELEMENT_NODE:1},chrome, document:doc, console, window:{}, setInterval(fn) {interval = fn;}, setTimeout, clearTimeout};
vm.createContext(context);
for (const path of ['extension/vehicle.js','extension/homenet-features.js']) vm.runInContext(read(path),context);
shortcut({action:'featuresShortcut'});
await tick();
const form = body.descendants().find((node) => node.tagName === 'FORM');
assert.ok(form, 'missing trim prompts the user');
assert.equal(calls.some((call) => call.action === 'vehicleFeatures'), false);
form.descendants().find((node) => node.tagName === 'INPUT').value = 'Rock Creek';
form.events.submit({preventDefault(){}});
await tick();
optionsOpen = true;
interval();
await tick();
const lookups = calls.filter((call) => call.action === 'vehicleFeatures');
assert.deepEqual(lookups.map((call) => [!!call.cacheOnly,call.vehicle.trim,call.installedOptions]), [
  [true,'Rock Creek',[]], [false,'Rock Creek',[]],
  [true,'Rock Creek',['P03: Premium Package']], [false,'Rock Creek',['P03: Premium Package']]
]);
assert.doesNotMatch(JSON.stringify(lookups), /SENTINEL|pageText|"selection"/);

let outbound;
const noop = {addListener(){}};
const worker = {
  AbortSignal, AbortController, URL, console, importScripts(){}, AAI_DEFAULT_SERVER_URL:'https://aai.example.test',
  fetch:async (_url,opts) => {outbound = JSON.parse(opts.body); return {ok:true,json:async()=>({})};},
  chrome:{runtime:{getManifest:()=>({version:'3.9.3'}),onInstalled:noop,onMessage:noop,onConnect:noop,getURL:x=>x},
    commands:{onCommand:noop},storage:{local:{get:async()=>({auth_token:'synthetic'})}},tabs:{}}
};
vm.runInNewContext(read('extension/background.js')+'\nthis.handlers=HANDLERS;',worker);
await worker.handlers.vehicleFeatures({...lookups[3],selection:'LEGACY_SENTINEL',pageText:'LEGACY_SENTINEL'});
assert.deepEqual(Object.keys(outbound).sort(),['cacheOnly','edmundsText','edmundsUrl','installedOptions','rooftopId','vehicle']);
assert.doesNotMatch(JSON.stringify(outbound),/SENTINEL/);

let modelInput;
let queriedKey;
const api = {
  crypto, URL, console, Date, HttpError:Error, checkExtensionVersion(){}, requireUser:async()=>({id:1}),
  readJson:async (r)=>r.body, str:(v)=>String(v??''), route:(fn)=>fn, json:(v)=>v,
  requestRooftops:()=>[], modelFor:()=> 'mock', getPrompt:async()=> 'Pick features', after(){},
  sql:async (_strings,key)=>{queriedKey=key;return [];},
  streamChat:async ({messages})=>{
    modelInput=messages;
    return {text:'{"trim":"Rock Creek","trimSource":"selection","features":["Adaptive Cruise"]}'};
  }
};
vm.runInNewContext(read('server/app/api/features/route.js').replace(/^import .*;$/gm,'').replace(/^export /gm,'')+'\nthis.post=POST;',api);
const original = {...outbound,selection:'LEGACY_SELECTION_SENTINEL',pageText:'LEGACY_PAGE_SENTINEL'};
assert.equal((await api.post({body:original})).trim,'Rock Creek');
assert.doesNotMatch(JSON.stringify(modelInput),/SENTINEL/);
assert.match(modelInput[1].content,/Requested trim: Rock Creek/);
assert.match(modelInput[1].content,/P03: Premium Package/);
const key = queriedKey;
modelInput = null;
assert.deepEqual(clone(await api.post({body:{...original,pageText:'A_DIFFERENT_SENTINEL',cacheOnly:true}})),{miss:true});
assert.equal(queriedKey,key,'obsolete page context cannot affect the cache key');
assert.equal(modelInput,null,'a cache-only request never calls the model');
console.log('HomeNet data-minimization checks passed (trim prompt, options refresh, cache, worker, and model request).');

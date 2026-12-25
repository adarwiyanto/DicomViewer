const test = require('node:test');
const assert = require('node:assert/strict');
const {identity,ageLabel,patientOverlay,createFullscreenController} = require('../src/engines/uiEngine');
const {resizeView} = require('../src/dicom/viewportGeometry');

test('DICOM age, sex, exam description and date are study-scoped; no guessed age', () => {
  const study = {id:1,study_instance_uid:'1.2.3',patient_id:'P1',patient_name:'SYNTHETIC',
    study_date:'20261224',patient_birth_date:'19901225',patient_sex:'F',study_description:'MRI Lumbosakral'};
  assert.deepEqual(identity(study), {name:'SYNTHETIC',id:'P1',age:'35 tahun',sex:'Perempuan',exam:'MRI Lumbosakral',date:'2026-12-24',accession:'-'});
  assert.equal(identity(study,{StudyInstanceUID:'1.2.3',PatientID:'P1',PatientAge:'036Y',PatientSex:'M',StudyDescription:'CT Thoraks'}).age,'36 tahun');
  assert.equal(identity(study,{StudyInstanceUID:'4.5.6',PatientAge:'099Y',StudyDescription:'wrong'}).age,'35 tahun');
  assert.equal(identity(study,{PatientID:'P2',PatientAge:'099Y'}).exam,'MRI Lumbosakral');
  assert.match(patientOverlay(study,{}),/35 tahun \| Perempuan\nMRI Lumbosakral/);
  assert.equal(ageLabel('006M','',''),'6 bulan');
  assert.equal(ageLabel('012D','',''),'12 hari');
  assert.equal(ageLabel('','20260230','20261224'),'Usia tidak tersedia');
  assert.equal(ageLabel('','20261225','20261224'),'Usia tidak tersedia');
  assert.equal(ageLabel('','',''),'Usia tidak tersedia');
});
test('manual viewport zoom and centered image coordinates survive fullscreen round trip', () => {
  const old={width:400,height:300}, full={width:1300,height:850}, image={columns:512,rows:512};
  const before={zoom:2.2,panX:-180,panY:-243};
  const after=resizeView(before,old,full,image);
  assert.equal(after.zoom,before.zoom);
  assert.deepEqual(resizeView(after,full,old,image),before);
  assert.equal(resizeView(before,{width:0,height:0},full,image),null);
  const fitted={zoom:300/512,panX:50,panY:0};
  const expanded=resizeView(fitted,old,full,image);
  assert.equal(expanded.zoom,850/512);
  assert.deepEqual(resizeView(expanded,full,old,image),fitted);
});
test('native fullscreen events and queued escape preserve one UI lifecycle', async () => {
  const calls=[],changes=[],errors=[];
  let handler,release;
  const ui=createFullscreenController({setNative: async value => {calls.push(value); await new Promise(r=>release=r); handler(value); return value;},
    subscribe:fn=>{handler=fn;return()=>{handler=null}},onChange:value=>changes.push(value),onError:e=>errors.push(e)});
  const entry=ui.toggle();
  await Promise.resolve();
  assert.deepEqual(calls,[true]);
  const exit=ui.toggle(false);
  release();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls,[true,false]);release();
  assert.equal(await entry,false);assert.equal(await exit,false);
  assert.equal(ui.active,false); assert.equal(errors.length,0);
  handler(true);assert.equal(ui.active,true);
  handler(false);assert.equal(ui.active,false);
  assert.ok(changes.includes(true));
  ui.dispose();assert.equal(handler,null);
});
test('fullscreen failure does not report successful OS fullscreen', async () => {
  const errors=[];
  const ui=createFullscreenController({setNative:async()=>false,onChange:()=>{},onError:e=>errors.push(e)});
  assert.equal(await ui.toggle(),false);assert.equal(errors.length,1);
});

test('window controller uses the existing BrowserWindow and synchronizes OS events', async () => {
  const {EventEmitter}=require('node:events');
  const {attachFullscreenEvents,setWindowFullscreen}=require('../src/main/uiWindowController');
  const messages=[];
  class FakeWindow extends EventEmitter {
    constructor(){super();this.active=false;this.webContents={isDestroyed:()=>false,send:(...msg)=>messages.push(msg)};}
    isDestroyed(){return false;}
    isFullScreen(){return this.active;}
    setFullScreen(value){this.active=value;this.emit(value?'enter-full-screen':'leave-full-screen');}
  }
  const win=new FakeWindow();const contents=win.webContents;
  attachFullscreenEvents(win);
  assert.equal(await setWindowFullscreen(win,true),true);
  assert.equal(await setWindowFullscreen(win,false),false);
  assert.deepEqual(messages,[['ui:viewerFullscreenChanged',true],['ui:viewerFullscreenChanged',false]]);
  assert.equal(win.webContents,contents);
  await assert.rejects(setWindowFullscreen(win,'true'),TypeError);
  win.setFullScreen=()=>{};
  assert.equal(await setWindowFullscreen(win,true,5),false);
});

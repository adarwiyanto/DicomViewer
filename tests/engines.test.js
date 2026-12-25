const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPatientDatabaseEngine } = require('../src/engines/patientDatabaseEngine');
const { createDicomEngine, previewFile } = require('../src/engines/dicomEngine');
const { createAiEngine, resolveExamPromptContext } = require('../src/engines/aiEngine');
const {parseDicomBuffer} = require('../src/dicom/dicomReader');
const fakeIpc = () => {const handlers = new Map(); return {handlers, handle(k, fn){assert(!handlers.has(k), 'Duplicate IPC '+k);handlers.set(k,fn)}}};
function sampleDicom(){
  function tag(g,e,vr,data){
    if (!Buffer.isBuffer(data)) {data=Buffer.from(data);if(data.length%2)data=Buffer.concat([data,Buffer.from(vr==='UI'?'\0':' ')]);}
    const long=['OB','OW','SQ','UN','UT'].includes(vr);
    const h=Buffer.alloc(long?12:8);h.writeUInt16LE(g);h.writeUInt16LE(e,2);h.write(vr,4);long?h.writeUInt32LE(data.length,8):h.writeUInt16LE(data.length,6);return Buffer.concat([h,data]);
  }
  const us=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b};
  const pixel=Buffer.alloc(8);[0,100,300,1000].forEach((v,i)=>pixel.writeUInt16LE(v,i*2));
  return Buffer.concat([Buffer.alloc(128),Buffer.from('DICM'),
    tag(2,0x10,'UI','1.2.840.10008.1.2.1'),
    tag(8,0x16,'UI','1.2.840.10008.5.1.4.1.1.2'),tag(8,0x18,'UI','2.25.12345678901'),
    tag(8,0x20,'DA','20261224'),tag(8,0x60,'CS','CT'),tag(8,0x1030,'LO','CT ABDOMEN TEST'),
    tag(0x10,0x10,'PN','SYNTHETIC^TEST'),tag(0x10,0x20,'LO','TEST-NOT-PATIENT'),tag(0x10,0x1010,'AS','035Y'),
    tag(0x20,0x0d,'UI','2.25.12345'),tag(0x20,0x0e,'UI','2.25.12346'),
    tag(0x20,0x11,'IS','1'),tag(0x20,0x13,'IS','1'),
    tag(0x28,2,'US',us(1)),tag(0x28,4,'CS','MONOCHROME2'),tag(0x28,0x10,'US',us(2)),tag(0x28,0x11,'US',us(2)),
    tag(0x28,0x100,'US',us(16)),tag(0x28,0x101,'US',us(16)),tag(0x28,0x102,'US',us(15)),tag(0x28,0x103,'US',us(0)),
    tag(0x28,0x1050,'DS','40'),tag(0x28,0x1051,'DS','400'),tag(0x7fe0,0x10,'OW',pixel)]);
}
test('DICOM explicit little endian and preview values',async()=>{
  const raw=sampleDicom();
  const parsed=parseDicomBuffer(raw,{includePixelData:true});
  assert.equal(parsed.meta.Rows,2);assert.equal(parsed.meta.PatientAge,'035Y');assert.deepEqual(Array.from(parsed.pixels),[0,100,300,1000]);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'adena-preview-'));
  try {const file=path.join(dir,'test.dcm');fs.writeFileSync(file,raw);const preview=await previewFile(file);assert.match(preview.imageUrl,/^data:image\/png;base64,/);} finally {fs.rmSync(dir,{recursive:true,force:true})}
});
test('Database, import, study draft isolation, API routes, persistence and AI consent',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'adena-test-')), dbPath=path.join(dir,'viewer.sqlite');
  try {
    const dialog={showMessageBox:async()=>({response:0})};
    const patient=await createPatientDatabaseEngine({dbPath,dialog});
    const dicom=createDicomEngine({...patient,dataDir:dir});
    const ai=createAiEngine({...patient,dicom,dialog,safeStorage:{isEncryptionAvailable:()=>false}});
    const ipc=fakeIpc();patient.registerIpc(ipc);dicom.registerIpc(ipc);ai.registerIpc(ipc);
    const sender={send(){},isDestroyed(){return false}};
    const invoke=(k,...args)=>ipc.handlers.get(k)({sender},...args);
    const scanDir=path.join(dir,'scans');fs.mkdirSync(scanDir);fs.writeFileSync(path.join(scanDir,'sample.dcm'),sampleDicom());
    const result=await invoke('import:folder',scanDir);
    assert.equal(result.imported,1,JSON.stringify(result));
    const studies=await invoke('studies:list');assert.equal(studies.length,1);
    const series=await invoke('series:list',studies[0].id);const instances=await invoke('instances:list',series[0].id);
    const decoded=await invoke('instance:readPixels',instances[0].id);assert.deepEqual([...decoded.pixels],[0,100,300,1000]);
    await invoke('report:saveForStudy',studies[0].id,'Study A only');
    const inserted=await patient.db.run('INSERT INTO studies(patient_db_id,study_instance_uid) VALUES(?,?)',[studies[0].patient_db_id,'2.25.99999']);
    assert.equal(await invoke('report:getByStudy',inserted.lastID),undefined);
    await invoke('report:saveForStudy',inserted.lastID,'Study B only');
    assert.equal((await invoke('report:getByStudy',studies[0].id)).report_body,'Study A only');
    const settings=await invoke('settings:getAi');assert(Array.isArray(settings.providers));
    await assert.rejects(invoke('ai:chat',{studyId:studies[0].id,message:'Test'}),/batal|dibatalkan/i);
    const registered=new Set([...ipc.handlers.keys(),...fs.readFileSync(path.join(__dirname,'../src/main/main.js'),'utf8').matchAll(/ipcMain\.handle\('([^']+)'/g)].map(x=>typeof x==='string'?x:x[1]));
    for(const [,channel] of fs.readFileSync(path.join(__dirname,'../src/main/preload.js'),'utf8').matchAll(/ipcRenderer\.invoke\('([^']+)'/g))assert(registered.has(channel),'Missing handler '+channel);
    const reopened=await createPatientDatabaseEngine({dbPath,dialog});
    assert.equal((await reopened.repo.getReportByStudy(reopened.db,studies[0].id)).report_body,'Study A only');
    assert(fs.existsSync(dbPath+'.pre-v2.8.0.bak'));
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
});
test('AI template exact and CT Urologi fallback to CT Abdomen',()=>{
  const templates={'CT Abdomen':'Abdomen','CT Thorax':'Thorax'};
  const result=resolveExamPromptContext(templates,['CT Abdomen'],{explicitExamType:'CT Urologi'});
  assert.equal(result.templateKey,'CT Abdomen');assert.equal(result.adaptation,'CT Urologi');
  assert.equal(resolveExamPromptContext({...templates,'CT Urologi':'Exact'},[],{explicitExamType:'CT Urologi'}).normalTemplate,'Exact');
});
test('Recovered decoder modules instantiate with their matching WASM',async()=>{
  for(const [dir,name,cls] of [['charls','charlswasm_decode','JpegLSDecoder'],['openjpeg','openjpegwasm_decode','J2KDecoder']]){
    const folder=path.join(__dirname,'../src/codecs',dir);const factory=require(path.join(folder,name+'.js'));
    const mod=await factory({locateFile:n=>path.join(folder,n)});const decoder=new mod[cls]();decoder.delete();
  }
});

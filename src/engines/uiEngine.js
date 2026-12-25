/* Presentation-only engine. The application supplies snapshots and commands;
   no database, DICOM decoding, AI provider or study mutation is performed here. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AdenaUiEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const text = value => String(value ?? '').trim();
  const first = (...values) => values.map(text).find(Boolean) || '';
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  function parseDate(value) {
    const raw = text(value).replace(/-/g, '');
    if (!/^\d{8}$/.test(raw)) return null;
    const y = +raw.slice(0, 4), m = +raw.slice(4, 6), d = +raw.slice(6);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth()+1 === m && date.getUTCDate() === d ? { y, m, d, date } : null;
  }
  function dateLabel(value) {
    const date = parseDate(value);
    return date ? [date.y, String(date.m).padStart(2, '0'), String(date.d).padStart(2, '0')].join('-') : '-';
  }
  function ageLabel(age, birth, examination) {
    const match = text(age).toUpperCase().match(/^(\d{3})([DWMY])$/);
    if (match) return Number(match[1]) + ' ' + ({D:'hari', W:'minggu', M:'bulan', Y:'tahun'})[match[2]];
    const b = parseDate(birth), s = parseDate(examination);
    if (!b || !s || s.date < b.date) return 'Usia tidak tersedia';
    let years = s.y - b.y;
    if (s.m < b.m || (s.m === b.m && s.d < b.d)) years--;
    if (years > 0) return years + ' tahun';
    let months = (s.y-b.y)*12+s.m-b.m-(s.d<b.d ? 1:0);
    return months > 0 ? months + ' bulan' : Math.floor((s.date-b.date)/86400000) + ' hari';
  }
  function sexLabel(value) {
    return ({M:'Laki-laki', F:'Perempuan', O:'Lainnya'})[text(value).toUpperCase()] || 'Jenis kelamin tidak tersedia';
  }
  function identity(study, meta = {}) {
    if (!study) return null;
    // Never mix instance metadata from an explicitly different study/patient.
    if ((meta.StudyInstanceUID && study.study_instance_uid && text(meta.StudyInstanceUID) !== text(study.study_instance_uid)) ||
        (meta.PatientID && study.patient_id && text(meta.PatientID) !== text(study.patient_id))) meta = {};
    const studyDate = first(meta.StudyDate, study.study_date);
    const modality = first(meta.Modality, study.modality_summary);
    const exam = first(meta.StudyDescription, study.study_description, study.exam_type,
      [modality, meta.BodyPartExamined].filter(Boolean).join(' ')) || 'Pemeriksaan tidak tersedia';
    return {
      name: first(study.patient_name, meta.PatientName) || 'Nama tidak tersedia',
      id: first(study.patient_id, meta.PatientID) || '-',
      age: ageLabel(meta.PatientAge, first(meta.PatientBirthDate, study.patient_birth_date), studyDate),
      sex: sexLabel(first(meta.PatientSex, study.patient_sex)),
      exam, date: dateLabel(studyDate), accession: first(study.accession_number, meta.AccessionNumber) || '-'
    };
  }
  function patientOverlay(study, meta) {
    const info = identity(study, meta);
    return info ? [info.name, 'ID: '+info.id, info.age+' | '+info.sex, info.exam].join('\n') : '';
  }
  function createFullscreenController({setNative, subscribe, onChange, onError = () => {}}) {
    let active = false, desired = false, inFlight = null;
    const apply = value => {
      active = !!value;
      if (!inFlight) desired = active;
      onChange(active);
    };
    const unsubscribe = subscribe?.(apply);
    async function reconcile() {
      try {
        while (active !== desired) {
          const target = desired;
          const actual = await setNative(target);
          if (typeof actual !== 'boolean') throw new Error('Status fullscreen tidak valid.');
          apply(actual);
          if (actual !== target) throw new Error('Sistem tidak dapat mengubah fullscreen.');
        }
      } catch (error) { desired = active; onError(error); }
      finally { inFlight = null; }
      return active;
    }
    return {
      get active() { return active; },
      toggle(force) {
        desired = typeof force === 'boolean' ? force : !desired;
        if (!inFlight) inFlight = Promise.resolve().then(reconcile);
        return inFlight;
      },
      dispose() { unsubscribe?.(); }
    };
  }
  function createUiEngine({document, storage, api, onLayoutChange, onError, canEnterFullscreen}) {
    const byId = id => document.getElementById(id);
    const layout = byId('workstationLayout'), viewer = byId('viewerLayout'), button = byId('btnReadingFullscreen');
    const storeGet = key => { try { return storage.getItem(key); } catch (_) { return null; } };
    const storeSet = (key, value) => { try { storage.setItem(key, value); } catch (_) {} };
    const fullscreen = createFullscreenController({
      setNative: api.setViewerFullscreen,
      subscribe: api.onViewerFullscreenChanged,
      onChange(active) {
        document.body.classList.toggle('ui-dicom-fullscreen', active);
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
        button.title = active ? 'Keluar fullscreen DICOM (Esc)' : 'Fullscreen hanya DICOM Viewer (F11)';
        button.querySelector('b').textContent = active ? 'Exit' : 'Full';
        button.querySelector('small').textContent = active ? 'Esc' : 'F11';
        onLayoutChange();
      },
      onError
    });
    function toggleFullscreen(force) {
      if (!fullscreen.active && force !== false && !canEnterFullscreen()) return Promise.resolve(false);
      return fullscreen.toggle(force);
    }
    // Capture F11 before text inputs or legacy tool handlers consume it.
    document.addEventListener('keydown', event => {
      if (event.key === 'F11' && !event.repeat) {
        event.preventDefault(); event.stopPropagation(); toggleFullscreen();
      }
      if (event.key === 'Escape' && fullscreen.active) {
        event.preventDefault(); toggleFullscreen(false);
      }
    }, true);
    function applySeries({cardiac, hidden, dataVisible}) {
      viewer.classList.toggle('series-hidden', !cardiac && hidden);
      viewer.classList.toggle('cardiac-data-open', cardiac && dataVisible);
      byId('cardiacRawDataDrawer').hidden = !(cardiac && dataVisible);
      const toggle = byId('btnToggleSeries');
      toggle.querySelector('b').textContent = cardiac ? 'Data' : 'Series';
      toggle.querySelector('small').textContent = cardiac ? (dataVisible ? 'Close' : 'Open') : (hidden ? 'Show' : 'Hide');
      toggle.title = cardiac ? 'Buka/tutup data series mentah' : 'Sembunyikan/tampilkan series';
      onLayoutChange();
    }
    function panelMaximized(maximized) {
      viewer.classList.toggle('report-maximized', maximized);
      byId('reportPanel').classList.toggle('is-maximized', maximized);
      const btn = byId('btnMaximizeReportPanel');
      btn.textContent = maximized ? '❐' : '⛶';
      btn.title = maximized ? 'Restore AI Chat' : 'Maximize AI Chat';
      btn.setAttribute('aria-label', btn.title);
      onLayoutChange();
    }
    function panelHidden(hidden) {
      viewer.classList.toggle('report-hidden', hidden);
      byId('reportPanel').hidden = hidden;
      byId('btnShowReportPanel').hidden = !hidden;
      onLayoutChange();
    }
    function bindPanelSizing() {
      const grip = byId('worklistResizeHandle'), hide = byId('btnCollapseWorklist');
      const reportGrip = byId('reportResizeHandle');
      const setWorklist = width => {
        const next = clamp(Math.round(width), 280, 620);
        layout.style.setProperty('--worklist-width', next+'px');
        storeSet('adena.worklistWidth', next);
        onLayoutChange();
      };
      const setReport = width => {
        const next = clamp(Math.round(width), 260, Math.max(260, Math.min(680, viewer.clientWidth-220)));
        viewer.style.setProperty('--report-panel-width', next+'px');
        storeSet('adena.reportWidth', next);
        onLayoutChange();
      };
      if (Number(storeGet('adena.worklistWidth')) >= 280) setWorklist(Number(storeGet('adena.worklistWidth')));
      if (Number(storeGet('adena.reportWidth')) >= 260) setReport(Number(storeGet('adena.reportWidth')));
      const bind = (element, move, keyboard, eligible = () => true) => {
        element.addEventListener('pointerdown', event => {
          if (!eligible() || event.button !== 0) return;
          event.preventDefault(); element.setPointerCapture(event.pointerId);
        });
        element.addEventListener('pointermove', event => {
          if (element.hasPointerCapture(event.pointerId) && eligible()) move(event);
        });
        element.addEventListener('keydown', event => {
          if (!eligible() || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
          event.preventDefault(); keyboard(event.key === 'ArrowLeft' ? -20 : 20);
        });
      };
      bind(grip, event => setWorklist(event.clientX-layout.getBoundingClientRect().left),
        delta => setWorklist(byId('patientWorklist').getBoundingClientRect().width+delta),
        () => !layout.classList.contains('worklist-collapsed') && !fullscreen.active);
      bind(reportGrip, event => { panelMaximized(false); setReport(viewer.getBoundingClientRect().right-event.clientX); },
        delta => { panelMaximized(false); setReport(byId('reportPanel').getBoundingClientRect().width-delta); },
        () => !fullscreen.active);
      hide.addEventListener('click', () => {
        const collapsed = layout.classList.toggle('worklist-collapsed');
        hide.textContent = collapsed ? '❯❯' : '❮❮';
        hide.title = collapsed ? 'Tampilkan daftar pasien' : 'Sembunyikan daftar pasien';
        hide.setAttribute('aria-expanded', String(!collapsed));
        onLayoutChange();
      });
    }
    const table = byId('patientsTable');
    const defaults = [36, 120, 112, 80];
    let widths = defaults.slice();
    try {
      const saved = JSON.parse(storeGet('adena.worklistColumns') || 'null');
      if (Array.isArray(saved) && saved.length === 4 && saved.every(n => Number.isFinite(n) && n >= 32 && n <= 500)) widths = saved;
    } catch (_) {}
    const columns = ['Status', 'Pasien / ID', 'Pemeriksaan', 'Tanggal'];
    function renderWorklist(rows, commands) {
      const doc = document;
      const colgroup = doc.createElement('colgroup');
      const thead = doc.createElement('thead'), header = doc.createElement('tr'), tbody = doc.createElement('tbody');
      const cols = columns.map((name, i) => {
        const col = doc.createElement('col'); colgroup.appendChild(col);
        const th = doc.createElement('th'); th.scope = 'col'; th.textContent = i === 0 ? '' : name; th.title = name;
        const grip = doc.createElement('span'); grip.className = 'column-grip'; grip.tabIndex = 0;
        grip.setAttribute('role','separator'); grip.setAttribute('aria-label','Ubah lebar kolom '+name);
        const adjust = next => { widths[i] = clamp(Math.round(next), i === 0 ? 32 : 55, 500); syncWidths(); storeSet('adena.worklistColumns', JSON.stringify(widths)); };
        let start;
        grip.addEventListener('pointerdown', e => { if(e.button!==0)return; e.preventDefault(); e.stopPropagation(); start={x:e.clientX,w:col.getBoundingClientRect().width}; grip.setPointerCapture(e.pointerId); });
        grip.addEventListener('pointermove', e => { if (grip.hasPointerCapture(e.pointerId) && start) adjust(start.w+e.clientX-start.x); });
        grip.addEventListener('keydown', e => { if (!['ArrowLeft','ArrowRight'].includes(e.key)) return; e.preventDefault(); adjust(col.getBoundingClientRect().width+(e.key==='ArrowLeft'?-10:10)); });
        th.appendChild(grip); header.appendChild(th);
        return col;
      });
      function syncWidths() { cols.forEach((col,i)=>col.style.width=widths[i]+'px'); table.style.setProperty('--patient-table-min', widths.reduce((a,b)=>a+b,0)+'px'); }
      thead.appendChild(header);
      table.replaceChildren(colgroup,thead,tbody);
      syncWidths();
      if (!rows.length) {
        const row=tbody.insertRow(), td=row.insertCell(); td.colSpan=4; td.className='muted'; td.textContent='Tidak ada pasien sesuai filter.'; return;
      }
      for (const data of rows) {
        const row=tbody.insertRow();
        row.className=['worklist-patient-row',data.selected?'selected':'',data.status==='new'?'patient-new':'',data.active?'active-patient-row':''].filter(Boolean).join(' ');
        row.dataset.patientId=String(data.id); row.tabIndex=0;
        const status=row.insertCell(), controls=doc.createElement('div'); controls.className='patient-cell-status';
        const check=doc.createElement('input'); check.type='checkbox'; check.className='patient-check'; check.checked=data.selected;
        check.setAttribute('aria-label','Pilih '+data.name);
        const dot=doc.createElement('span'); dot.className='status-dot '+data.status; dot.title=data.statusText;
        controls.append(check,dot); status.appendChild(controls);
        const patient=row.insertCell(), patientText=doc.createElement('div'); patientText.className='patient-primary-text'; patient.appendChild(patientText);
        const line=(target,tag,value)=>{ const el=doc.createElement(tag); el.textContent=value; el.title=value; target.appendChild(el); };
        line(patientText,'b',data.name); line(patientText,'small',data.patientId);
        const exam=row.insertCell(); exam.className='patient-exam'; line(exam,'b',data.modality); line(exam,'small',data.exam);
        const date=row.insertCell(); date.className='patient-exam'; line(date,'small',data.date);
        check.addEventListener('click', event=>{event.stopPropagation(); commands.select(data.id,check.checked); row.classList.toggle('selected',check.checked);});
        row.addEventListener('click',()=>commands.open(data.id));
        row.addEventListener('keydown',e=>{if(e.target===row && e.key==='Enter'){e.preventDefault();commands.open(data.id);}});
      }
    }
    function renderIdentity(study, meta) {
      const info = identity(study, meta);
      const patient = byId('activePatientIdentity'), details = byId('activeStudyIdentity');
      patient.textContent = info ? info.name+' · ID: '+info.id+' · '+info.age+' · '+info.sex : 'Pilih pasien dari database';
      details.textContent = info ? info.exam+' · '+info.date+' · Acc: '+info.accession : '';
      patient.title=patient.textContent; details.title=details.textContent;
    }
    function renderCounts({total, fresh, opened}) {
      const target = byId('worklistStats');
      const make=(label,value,cls)=>{
        const card=document.createElement('div');card.className='count-card '+cls;
        const small=document.createElement('small');small.textContent=label;
        const bold=document.createElement('b');bold.textContent=String(value);
        card.append(small,bold);return card;
      };
      target.replaceChildren(make('Total',total,''),make('Baru',fresh,'count-new'),make('Dibuka',opened,'count-read'));
    }
    function renderStudyDetails(study, meta, studies, seriesCount) {
      const info=identity(study,meta), detail=byId('studyDetail'), picker=byId('studyPicker');
      if (!info) detail.textContent='Belum ada studi dipilih.';
      else {
        const make=(tag,content)=>{const el=document.createElement(tag);el.textContent=content;return el;};
        detail.replaceChildren(make('b',info.name),make('span','ID: '+info.id+' · '+info.age+' · '+info.sex),
          make('span',info.exam),make('span',info.date+' · '+seriesCount+' series'));
      }
      const choices=studies.map(row=>{const option=document.createElement('option');option.value=String(row.id);option.textContent=dateLabel(row.study_date)+' · '+first(row.study_description,row.modality_summary,'Study');return option;});
      if(!choices.length){const option=document.createElement('option');option.textContent='Belum ada pasien';option.value='';choices.push(option);}
      picker.replaceChildren(...choices);
      picker.disabled=!study || !studies.length;picker.value=study?String(study.id):'';
      for (const id of ['btnDetailViewer','btnDetailReport','btnDetailExport']) byId(id).disabled=!study;
    }
    return {fullscreen, toggleFullscreen, applySeries, panelMaximized, panelHidden, bindPanelSizing, renderWorklist, renderIdentity, renderCounts, renderStudyDetails};
  }
  return {identity, patientOverlay, ageLabel, sexLabel, dateLabel, createFullscreenController, createUiEngine};
});

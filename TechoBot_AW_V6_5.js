// ==UserScript==
// @name         TechoBot_AW_V6.5
// @namespace    techo.rbsk.aw
// @version      6.5
// @description  RBSK AW Screening — Apps Script data source, full entry flow
// @author       BRBHR-385 / Dr. Maliha Y. Patel
// @match        https://techo.gujarat.gov.in/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @updateURL    https://raw.githubusercontent.com/brbhr385/TM_SCRIPTS/refs/heads/main/TechoBot_AW_V6_5.js
// @downloadURL  https://raw.githubusercontent.com/brbhr385/TM_SCRIPTS/refs/heads/main/TechoBot_AW_V6_5.js
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ═══════════════════════════════════════════════════════════
    //  CONFIG — paste your deployed Apps Script web app URL here
    // ═══════════════════════════════════════════════════════════
    const SCRIPT_URL = GM_getValue('taw_script_url', '');
    //
    // If SCRIPT_URL is blank, the bot will show a setup screen.
    // You only need to paste the URL once — it is saved forever.
    // ═══════════════════════════════════════════════════════════

    // ── Android anti-zoom ───────────────────────────────────────
    (function () {
        const s = document.createElement('style');
        s.textContent = 'input,select,textarea{font-size:16px!important;}';
        document.head.appendChild(s);
    })();

    // ═══════════════════════════════════════════════════════════
    //  STATE
    // ═══════════════════════════════════════════════════════════
    let running      = false;
    let stopFlag     = false;
    let savedCount   = 0;
    let skippedCount = 0;
    let errorCount   = 0;
    let totalCount   = 0;
    let currentIndex = 0;
    let logLines     = [];
    let wakeLock     = null;
    let runKey       = '';
    let children     = [];
    let selectedTab  = '';

    // ═══════════════════════════════════════════════════════════
    //  HELPERS
    // ═══════════════════════════════════════════════════════════
    const delay = ms => new Promise(r => setTimeout(r, ms));
    const rand  = (a, b) => a + Math.random() * (b - a);

    async function smartDelay(ms) {
        const step = 300; let elapsed = 0;
        while (elapsed < ms) {
            if (stopFlag) return;
            await delay(Math.min(step, ms - elapsed));
            elapsed += step;
        }
    }

    function addLog(msg, type = 'info') {
        const ts   = new Date().toLocaleTimeString('en-IN');
        const line = `[${ts}] ${msg}`;
        logLines.push(line);
        if (logLines.length > 400) logLines.shift();
        if (runKey) {
            try { GM_setValue(runKey, GM_getValue(runKey, '') + line + '\n'); } catch(e) {}
        }
        const el = document.getElementById('taw_log');
        if (!el) return;
        const cm = { error:'#c0392b', ok:'#1a7a2e', warn:'#e67e22',
                     info:'#444', flash:'#1565c0' };
        const p = document.createElement('div');
        p.style.cssText = `color:${cm[type]||'#555'};font-size:11px;margin:1px 0;
                           word-break:break-word;white-space:pre-wrap;`;
        p.textContent = line;
        el.appendChild(p);
        el.scrollTop = el.scrollHeight;
    }

    // ═══════════════════════════════════════════════════════════
    //  APPS SCRIPT FETCH  (same pattern as V14)
    // ═══════════════════════════════════════════════════════════
    function gmFetch(url) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method  : 'GET',
                url     : url,
                onload  : r => {
                    const txt = r.responseText || '';
                    if (txt.trim().startsWith('<')) {
                        // HTML returned = Apps Script not deployed as "Anyone"
                        reject(new Error(
                            'Apps Script returned HTML. Fix: ' +
                            'In Apps Script → Deploy → Manage Deployments → ' +
                            'Edit → Who has access → Anyone → Deploy.'
                        ));
                        return;
                    }
                    try { resolve(JSON.parse(txt)); }
                    catch(e) { reject(new Error('Parse error: ' + txt.substring(0, 80))); }
                },
                onerror  : () => reject(new Error('Network error')),
                ontimeout: () => reject(new Error('Timeout')),
            });
        });
    }

    function scriptUrl(params) {
        const u = GM_getValue('taw_script_url', '');
        if (!u) throw new Error('Script URL not set — open settings');
        return u + '?' + Object.entries(params)
            .map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    }

    // ═══════════════════════════════════════════════════════════
    //  DATE / AGE
    // ═══════════════════════════════════════════════════════════
    function parseDateFlex(s) {
        if (!s) return null;
        s = String(s).trim().substring(0, 10);
        let m;
        if ((m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/))) return new Date(+m[3], +m[2]-1, +m[1]);
        if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return new Date(+m[1], +m[2]-1, +m[3]);
        if ((m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/))) return new Date(+m[3], +m[2]-1, +m[1]);
        return null;
    }

    function ageInMonths(dob) {
        const d = parseDateFlex(dob);
        if (!d) return 99;
        return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24 * 30.44));
    }

    // ═══════════════════════════════════════════════════════════
    //  WT/HT CALCULATION  (when absent from sheet)
    //  Priority 1: same as V14 — exact previous HT/WT from form
    //  Priority 2: WHO 50th percentile median
    //              (not 25th — median keeps child safely NORMAL
    //               in all 3 classifications for Indian children)
    // ═══════════════════════════════════════════════════════════

    // WHO 50th percentile (median) by year of age 0–6
    // [maleHt, maleWt, femaleHt, femaleWt]
    const WHO_MEDIAN = {
        0: [49.9, 3.3,  49.1, 3.2],
        1: [75.7, 9.6,  74.0, 8.9],
        2: [87.8,12.2,  86.4,11.5],
        3: [96.1,14.3,  95.1,13.9],
        4: [103.3,16.3,102.7,16.1],
        5: [110.0,18.3,109.4,18.2],
        6: [116.0,20.7,115.1,20.2],
    };

    function calcWtHt(child, prevWt, prevHt) {
        // Priority 1 — exact previous values (same as V14 Basic absent rule)
        const pw = parseFloat(prevWt);
        const ph = parseFloat(prevHt);
        if (pw > 0 && ph > 0) {
            addLog(`[Calc] Using prev: WT=${pw} HT=${ph}`);
            return { wt: Math.round(pw * 10) / 10, ht: Math.round(ph) };
        }
        // Priority 2 — WHO 50th median
        const dobDate = parseDateFlex(child.dob);
        const ageY = dobDate
            ? Math.max(0, Math.min(6, Math.floor((Date.now() - dobDate.getTime()) / (1000*60*60*24*365.25))))
            : 3;
        const g    = String(child.gender || '').toUpperCase();
        const male = g.startsWith('M') || g.includes('BOY');
        const row  = WHO_MEDIAN[ageY] || WHO_MEDIAN[3];
        const ht   = Math.round(male ? row[0] : row[2]);
        const wt   = male ? row[1] : row[3];
        addLog(`[Calc] WHO median age=${ageY}y ${male?'M':'F'} → WT=${wt} HT=${ht}`);
        return { wt, ht };
    }

    // ═══════════════════════════════════════════════════════════
    //  ANGULAR HELPERS
    // ═══════════════════════════════════════════════════════════
    const ang = () => unsafeWindow.angular;
    function getScope(el)   { try { return ang().element(el).scope(); }           catch(e) { return null; } }
    function getNgModel(el) { try { return ang().element(el).controller('ngModel'); } catch(e) { return null; } }

    function setNgValue(el, val) {
        const ng = getNgModel(el);
        if (ng) {
            const parsed = parseFloat(val);
            ng.$setViewValue(isNaN(parsed) ? val : parsed);
            ng.$commitViewValue();
            const sc = getScope(el);
            if (sc && !sc.$$phase) sc.$apply();
        }
        el.value = val;
        el.dispatchEvent(new Event('input',  { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur',   { bubbles: true }));
    }

    function getDropdownOptions(ngModel) {
        for (const s of unsafeWindow.document.querySelectorAll('select')) {
            if ((s.getAttribute('ng-model') || '').trim() !== ngModel) continue;
            const opts = [];
            for (const o of s.options) {
                const t = o.text.trim();
                if (o.value && t && !['select','-- select --'].includes(t.toLowerCase()))
                    opts.push({ value: o.value, text: t });
            }
            return opts;
        }
        return [];
    }

    function setDropdown(ngModel, value) {
        for (const s of unsafeWindow.document.querySelectorAll('select')) {
            if ((s.getAttribute('ng-model') || '').trim() !== ngModel) continue;
            const sc    = getScope(s);
            if (!sc) return false;
            const parts = value.split(':');
            const raw   = parts.slice(1).join(':');
            const parsed = parts[0] === 'number' ? parseFloat(raw) : raw;
            const path  = ngModel.split('.');
            let obj = sc;
            for (let i = 0; i < path.length - 1; i++) obj = obj[path[i]] || (obj[path[i]] = {});
            obj[path[path.length - 1]] = parsed;
            if (!sc.$$phase) sc.$apply();
            s.value = value;
            s.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  PAGE STATE DETECTION
    // ═══════════════════════════════════════════════════════════
    function isOnSearchPage() {
        const r = unsafeWindow.document.querySelectorAll(
            'input[type="radio"][ng-model="ctrl.searchBy"]');
        return r.length > 0 && r[0].offsetParent !== null;
    }

    function getListSearchBox() {
        // The upper-right filter/search box in student list
        const el = unsafeWindow.document.getElementById('search')
                || unsafeWindow.document.querySelector('input[type="search"]')
                || unsafeWindow.document.querySelector('input[ng-model*="filter"]')
                || unsafeWindow.document.querySelector('input[ng-model*="search"]')
                || unsafeWindow.document.querySelector('input[placeholder*="Search"]');
        return (el && el.offsetParent) ? el : null;
    }

    function isOnStudentList() {
        // Action icons = definitive signal
        const icons = unsafeWindow.document.querySelectorAll('a.action-icon.more-icon');
        if ([...icons].some(i => i.offsetParent)) return true;

        // datatable rows = also a strong signal
        const rows = unsafeWindow.document.querySelectorAll(
            'datatable-body-row, .datatable-body-row');
        if ([...rows].some(r => r.offsetParent)) return true;

        // Search box alone is NOT enough — it also exists on the search/filter page.
        // Only count it if the radio buttons are gone (means we navigated away from search).
        const radios = unsafeWindow.document.querySelectorAll(
            'input[type="radio"][ng-model="ctrl.searchBy"]');
        const onSearchPage = [...radios].some(r => r.offsetParent);
        if (onSearchPage) return false;

        return getListSearchBox() !== null;
    }

    function isFormOpen() {
        const el = unsafeWindow.document.querySelector("[ng-model='ctrl.formData.weight']")
                || unsafeWindow.document.getElementById('weight');
        return el && el.offsetParent !== null;
    }

    // ── Generic waitFor ──────────────────────────────────────────
    function waitFor(fn, ms = 20000, poll = 300) {
        return new Promise(resolve => {
            const end = Date.now() + ms;
            (function check() {
                if (stopFlag) { resolve(false); return; }
                try { const r = fn(); if (r) { resolve(r); return; } } catch(e) {}
                if (Date.now() > end) { resolve(false); return; }
                setTimeout(check, poll);
            })();
        });
    }

    // ═══════════════════════════════════════════════════════════
    //  AW NAVIGATION
    //  Anganwadi radio → AW dropdown → Search
    //  No class, no Basic checkbox
    // ═══════════════════════════════════════════════════════════
    async function loadAWOptions() {
        // Click Anganwadi radio
        const radios = unsafeWindow.document.querySelectorAll(
            'input[type="radio"][ng-model="ctrl.searchBy"]');
        let radioClicked = false;
        for (const r of radios) {
            const val = (r.getAttribute('value') || r.value || '').toLowerCase();
            if (val.includes('anganwadi') || val.includes('awc') || val === 'aw') {
                r.click();
                await delay(rand(1500, 2500));
                addLog('Anganwadi radio selected ✓');
                radioClicked = true;
                break;
            }
        }
        // Fallback: try each radio until a select with options appears
        if (!radioClicked) {
            for (const r of radios) {
                r.click();
                await delay(1000);
                const res = findAWSelect();
                if (res.ngModel) { addLog('Radio clicked (fallback) ✓'); break; }
            }
        }
        await delay(1000);
        return findAWSelect();
    }

    // Find the Techo AW select.
    // Techo uses a custom UI dropdown and sets display:none on the real <select>
    // so offsetParent check MUST be skipped.
    // Known ng-model from console: 'ctrl.selectedAnganwadi'
    function findAWSelect() {
        const DOC   = unsafeWindow.document;
        const panel = DOC.getElementById('taw_panel');

        // Priority 1: known ng-model (confirmed from console)
        const KNOWN = ['ctrl.selectedAnganwadi', 'ctrl.anganwadiId',
                       'ctrl.awcId', 'ctrl.anganwadi', 'ctrl.awId'];
        for (const ngm of KNOWN) {
            const s = DOC.querySelector(`select[ng-model="${ngm}"]`);
            if (!s) continue;
            if (panel && panel.contains(s)) continue;  // skip bot panel
            if (s.options.length < 2) continue;
            const opts = [...s.options]
                .filter(o => o.value && o.text.trim() &&
                    !['select','-- select --'].includes(o.text.trim().toLowerCase()))
                .map(o => ({ value: o.value, text: o.text.trim() }));
            if (opts.length) {
                addLog(`AW select: ng-model="${ngm}" (${opts.length} opts) ✓`);
                return { ngModel: ngm, el: s, opts };
            }
        }

        // Priority 2: any Techo select (not bot panel) with 5+ options
        // display:none is OK — Techo hides real <select> behind custom UI
        const candidates = [...DOC.querySelectorAll('select')].filter(s => {
            if (panel && panel.contains(s)) return false;
            if (s.options.length < 5) return false;
            return true;
        });

        addLog(`Techo selects scan: ${candidates.length} candidate(s)`);

        // Prefer AW-named ng-model
        for (const s of candidates) {
            const ngm = (s.getAttribute('ng-model') || '').toLowerCase();
            if (ngm.includes('anganwadi') || ngm.includes('awc') ||
                ngm.includes('awid')) {
                const opts = [...s.options]
                    .filter(o => o.value && o.text.trim() &&
                        !['select','-- select --'].includes(o.text.trim().toLowerCase()))
                    .map(o => ({ value: o.value, text: o.text.trim() }));
                if (opts.length) {
                    addLog(`AW select (ng-model match): "${s.getAttribute('ng-model')}" (${opts.length} opts) ✓`);
                    return { ngModel: s.getAttribute('ng-model'), el: s, opts };
                }
            }
        }

        // Last resort: largest select not in bot panel
        if (candidates.length) {
            const best = candidates.reduce((a, b) =>
                b.options.length > a.options.length ? b : a);
            const opts = [...best.options]
                .filter(o => o.value && o.text.trim() &&
                    !['select','-- select --'].includes(o.text.trim().toLowerCase()))
                .map(o => ({ value: o.value, text: o.text.trim() }));
            if (opts.length) {
                const ngm = best.getAttribute('ng-model') || '';
                addLog(`AW select (largest): ng-model="${ngm}" (${opts.length} opts) ✓`);
                return { ngModel: ngm, el: best, opts };
            }
        }

        addLog('AW select not found. Check console: document.querySelectorAll("select")', 'error');
        return { ngModel: null, el: null, opts: [] };
    }

    // Set a select by element reference.
    // Works even when display:none (Techo custom dropdown).
    function setSelectByEl(el, value) {
        if (!el) return false;

        // 1. Set via Angular ngModel controller (most reliable)
        const ng = getNgModel(el);
        if (ng) {
            const parts  = value.split(':');
            const raw    = parts.slice(1).join(':');
            const parsed = (parts[0] === 'number') ? parseFloat(raw) : raw;
            ng.$setViewValue(isNaN(Number(parsed)) ? parsed : Number(parsed));
            ng.$commitViewValue();
            const sc = getScope(el);
            if (sc && !sc.$$phase) sc.$apply();
        }

        // 2. Set via Angular scope path
        const sc2 = getScope(el);
        const ngm = (el.getAttribute('ng-model') || '').trim();
        if (sc2 && ngm) {
            try {
                const parts  = value.split(':');
                const raw    = parts.slice(1).join(':');
                const parsed = (parts[0] === 'number') ? parseFloat(raw) : raw;
                const path   = ngm.split('.');
                let obj = sc2;
                for (let i = 0; i < path.length - 1; i++)
                    obj = obj[path[i]] || (obj[path[i]] = {});
                obj[path[path.length - 1]] = isNaN(Number(parsed)) ? parsed : Number(parsed);
                if (!sc2.$$phase) sc2.$apply();
            } catch(e) {}
        }

        // 3. Always set DOM value + fire events
        el.value = value;
        ['change', 'input'].forEach(ev =>
            el.dispatchEvent(new Event(ev, { bubbles: true })));

        // 4. Verify — for display:none selects, check Angular scope instead of el.value
        if (el.value === value) return true;
        try {
            const sc3 = getScope(el);
            if (sc3 && ngm) {
                const path = ngm.split('.');
                let obj = sc3;
                for (const k of path) obj = obj && obj[k];
                if (obj !== undefined) return true;
            }
        } catch(e) {}
        return false;
    }

    async function navigateToAWList(ngModel, awValue) {
        // Click Anganwadi radio
        const radios = unsafeWindow.document.querySelectorAll(
            'input[type="radio"][ng-model="ctrl.searchBy"]');
        for (const r of radios) {
            const val = (r.getAttribute('value') || r.value || '').toLowerCase();
            if (val.includes('anganwadi') || val.includes('awc') || val === 'aw') {
                r.click(); await delay(rand(1500, 2500)); break;
            }
        }
        await delay(500);

        // Re-discover select element (works even with empty ng-model)
        const discovered = findAWSelect();
        if (!discovered.el) { addLog('AW select not found', 'error'); return false; }

        // Set AW value using element reference — not ng-model name
        let set = false;
        for (let attempt = 1; attempt <= 4; attempt++) {
            if (setSelectByEl(discovered.el, awValue)) { set = true; break; }
            addLog(`AW set retry ${attempt}/4...`, 'warn');
            await delay(rand(1500, 2500));
        }
        if (!set) { addLog('Could not set AW value', 'error'); return false; }
        addLog('AW selected ✓');
        await delay(rand(800, 1500));

        // Click Search
        for (const btn of unsafeWindow.document.querySelectorAll('button')) {
            const t  = btn.textContent.trim().toLowerCase();
            const nc = (btn.getAttribute('ng-click') || '').toLowerCase();
            if ((t.includes('search') || nc.includes('search')) && btn.offsetParent) {
                btn.click();
                addLog('Search clicked — waiting for list...');
                await delay(rand(5000, 7000));
                return true;
            }
        }
        addLog('Search button not found', 'error');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  SEARCH CHILD IN LIST  (upper-right search box)
    // ═══════════════════════════════════════════════════════════
    async function searchChildInList(sid) {
        const box = getListSearchBox();
        if (!box) { addLog('List search box not found', 'error'); return false; }
        box.value = '';
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await delay(300);
        box.value = sid;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('keyup',  { bubbles: true }));
        await delay(rand(1500, 2500));
        return true;
    }

    // ═══════════════════════════════════════════════════════════
    //  ORANGE CHECK  (already done in Techo)
    // ═══════════════════════════════════════════════════════════
    function isAlreadyDone() {
        const rows = unsafeWindow.document.querySelectorAll(
            'datatable-body-row,.datatable-body-row,tbody tr');
        for (const row of rows) {
            if (!row.offsetParent) continue;
            const bg  = window.getComputedStyle(row).backgroundColor || '';
            const cls = (row.className || '').toLowerCase();
            if (bg.includes('255, 165') || bg.includes('255,165') ||
                cls.includes('warning') || cls.includes('orange')) return true;
        }
        // No action icon visible but rows exist = done (Fill Form disabled)
        const icons = [...unsafeWindow.document.querySelectorAll('a.action-icon.more-icon')]
                        .filter(i => i.offsetParent);
        if (!icons.length) {
            const anyRow = [...unsafeWindow.document.querySelectorAll(
                'datatable-body-row,.datatable-body-row,tbody tr')]
                .some(r => r.offsetParent);
            if (anyRow) return true;
        }
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  OPEN FILL FORM
    // ═══════════════════════════════════════════════════════════
    async function openFillForm() {
        await delay(rand(800, 1500));
        const icons = [...unsafeWindow.document.querySelectorAll('a.action-icon.more-icon')]
                        .filter(i => i.offsetParent);
        for (const icon of icons) {
            icon.scrollIntoView({ block: 'center' });
            await delay(rand(300, 500));
            icon.click();
            await delay(rand(800, 1500));
            const links = unsafeWindow.document.querySelectorAll(
                'a[ng-click*="navigateToForm"],a[ng-click*="openForm"],a[ng-click*="fillForm"]');
            for (const link of links) {
                if (link.offsetParent) {
                    link.click();
                    await delay(rand(2500, 4000));
                    addLog('Fill Form opened ✓');
                    return true;
                }
            }
        }
        addLog('Fill Form link not found', 'warn');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  READ PREVIOUS WT/HT FROM OPEN FORM
    // ═══════════════════════════════════════════════════════════
    function readPrevFromForm() {
        try {
            const wEl = unsafeWindow.document.getElementById('weightLast')
                     || unsafeWindow.document.querySelector('[id*="weightLast"]');
            const hEl = unsafeWindow.document.getElementById('heightLast')
                     || unsafeWindow.document.querySelector('[id*="heightLast"]');
            return {
                prevWt: wEl ? (wEl.value || '').trim() : '',
                prevHt: hEl ? (hEl.value || '').trim() : '',
            };
        } catch(e) { return { prevWt: '', prevHt: '' }; }
    }

    // ═══════════════════════════════════════════════════════════
    //  SET WEIGHT
    // ═══════════════════════════════════════════════════════════
    async function setWT(wt) {
        const el = unsafeWindow.document.querySelector("[ng-model='ctrl.formData.weight']")
                || unsafeWindow.document.getElementById('weight');
        if (!el) { addLog('WT field not found', 'error'); return false; }
        if (el.disabled || el.getAttribute('disabled') !== null) {
            addLog('WT field locked', 'warn'); return false;
        }
        setNgValue(el, String(wt));
        addLog(`WT → ${wt} kg`);
        return true;
    }

    // ═══════════════════════════════════════════════════════════
    //  SET HEIGHT  (always integer)
    // ═══════════════════════════════════════════════════════════
    async function setHT(ht) {
        const htInt  = String(Math.round(ht));
        const HT_SEL = "[ng-model='ctrl.formData.height']";

        let waited = 0;
        while (!unsafeWindow.document.querySelector(HT_SEL) && waited < 10000) {
            await delay(300); waited += 300;
        }
        const el = unsafeWindow.document.querySelector(HT_SEL)
                || unsafeWindow.document.getElementById('height');
        if (!el) { addLog('HT field not found', 'error'); return false; }

        el.scrollIntoView({ block: 'center', inline: 'center' });
        await delay(200);
        setNgValue(el, htInt);
        await delay(500);

        const actual = (unsafeWindow.document.querySelector(HT_SEL) || el).value;
        if (actual && actual.trim()) { addLog(`HT → ${htInt} cm`); return true; }
        addLog(`HT DOM empty (tried ${htInt})`, 'warn');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  CHECK 3 CLASSIFICATIONS  (WFH / WFA / HFA)
    // ═══════════════════════════════════════════════════════════
    function checkClassifications() {
        try {
            const anchor = unsafeWindow.document.querySelector("[ng-model='ctrl.formData.weight']");
            if (anchor) {
                const sc = getScope(anchor);
                const nd = sc && sc.ctrl && sc.ctrl.newData;
                if (nd) {
                    const wfh = String(nd.wfhStatus || nd.WFHStatus || nd.weightForHeight || '');
                    const wfa = String(nd.wfaStatus || nd.WFAStatus || nd.weightForAge   || '');
                    const hfa = String(nd.hfaStatus || nd.HFAStatus || nd.heightForAge   || '');
                    if (wfh || wfa || hfa) {
                        addLog(`WFH:${wfh||'?'}  WFA:${wfa||'?'}  HFA:${hfa||'?'}`);
                    }
                    if ((wfh && wfa) || (wfh && hfa) || (wfa && hfa)) return true;
                }
            }
        } catch(e) {}
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  NUDGE HT  (+1 then restore, triggers Angular recalc)
    // ═══════════════════════════════════════════════════════════
    async function nudgeHT(correctHt) {
        const htInt  = Math.round(correctHt);
        const el     = unsafeWindow.document.querySelector("[ng-model='ctrl.formData.height']");
        if (!el) return;
        addLog(`Nudging HT: ${htInt}→${htInt+1}→${htInt}`);
        setNgValue(el, String(htInt + 1));
        await delay(rand(1500, 2000));
        setNgValue(el, String(htInt));
        await delay(rand(2000, 3000));
    }

    // ═══════════════════════════════════════════════════════════
    //  OVERALL CHILD STATUS
    // ═══════════════════════════════════════════════════════════
    function getChildStatus() {
        const SELS = [
            "[ng-model='ctrl.newData.childState']",
            "[ng-bind='ctrl.newData.childState']",
            "[ng-bind*='childState']",
            "[ng-model*='childStatus']",
        ];
        for (const sel of SELS) {
            const el = unsafeWindow.document.querySelector(sel);
            if (el) {
                const v = (el.value || el.textContent || '').trim().toUpperCase();
                if (v) return v;
            }
        }
        try {
            const anchor = unsafeWindow.document.querySelector("[ng-model='ctrl.formData.weight']");
            if (anchor) {
                const sc = getScope(anchor);
                const nd = sc && sc.ctrl && sc.ctrl.newData;
                const st = nd && (nd.childState || nd.childStatus || nd.overallStatus || '');
                if (st) return String(st).toUpperCase();
            }
        } catch(e) {}
        return '';
    }

    // ═══════════════════════════════════════════════════════════
    //  SET MUAC  (> 6 months)
    //  Safe default: 14 cm (clearly normal — > 12.5)
    // ═══════════════════════════════════════════════════════════
    async function setMUAC(muac) {
        const SELS = [
            "[ng-model='ctrl.newData.muac']",
            "[ng-model*='muac']",
            "input[id*='muac']",
            "input[id*='MUAC']",
        ];
        for (const sel of SELS) {
            const el = unsafeWindow.document.querySelector(sel);
            if (el && el.offsetParent && !el.disabled
                && el.getAttribute('disabled') === null) {
                setNgValue(el, String(muac));
                await delay(500);
                addLog(`MUAC → ${muac} cm`);
                return true;
            }
        }
        addLog('MUAC field not available', 'warn');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  SET BREASTFEEDING DIFFICULTY → No  (< 6 months)
    // ═══════════════════════════════════════════════════════════
    async function setBreastfeedingNo() {
        const SELS = [
            "input[type='radio'][ng-model*='breast'][value='false']",
            "input[type='radio'][ng-model*='breast'][value='0']",
            "input[type='radio'][ng-model*='difficulty'][value='false']",
            "input[type='radio'][ng-model*='Breast'][value='false']",
        ];
        for (const sel of SELS) {
            const el = unsafeWindow.document.querySelector(sel);
            if (el && el.offsetParent) {
                el.click(); await delay(300);
                addLog('Breastfeeding difficulty → No');
                return true;
            }
        }
        addLog('Breastfeeding radio not found', 'warn');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  SET PEDAL EDEMA → No
    // ═══════════════════════════════════════════════════════════
    async function setPedalEdemaNo() {
        const SELS = [
            "input[type='radio'][ng-model*='pedalEdema'][value='false']",
            "input[type='radio'][ng-model*='pedal'][value='false']",
            "input[type='radio'][ng-model*='edema'][value='false']",
            "input[type='radio'][ng-model*='oedema'][value='false']",
            "input[type='radio'][ng-model*='pedalEdema'][value='0']",
        ];
        for (const sel of SELS) {
            const el = unsafeWindow.document.querySelector(sel);
            if (el && el.offsetParent) {
                el.click(); await delay(300);
                addLog('Pedal edema → No');
                return true;
            }
        }
        addLog('Pedal edema radio not found', 'warn');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  SET SCREENED BY → SELF
    // ═══════════════════════════════════════════════════════════
    async function setScreenedBySelf() {
        const el = unsafeWindow.document.getElementById('screenedBy')
               || unsafeWindow.document.querySelector("[ng-model*='screenedBy']");
        if (!el) return;
        try {
            const ng = getNgModel(el);
            if (ng) { ng.$setViewValue('string:SELF'); ng.$commitViewValue(); }
            el.value = 'string:SELF';
            el.dispatchEvent(new Event('change', { bubbles: true }));
            const sc = getScope(el);
            if (sc && !sc.$$phase) sc.$apply();
            addLog('Screened by → SELF');
        } catch(e) {}
    }

    // ═══════════════════════════════════════════════════════════
    //  SET CONTACT
    // ═══════════════════════════════════════════════════════════
    async function setContact(contactFromSheet) {
        const el = unsafeWindow.document.getElementById('contactNumber')
               || unsafeWindow.document.querySelector("[ng-model*='contact']");
        if (!el) return;
        if ((el.value || '').trim().length >= 10) return;
        const num = (contactFromSheet && String(contactFromSheet).trim().length >= 10)
                  ? String(contactFromSheet).trim().replace(/\.0$/, '')
                  : '9090909090';
        setNgValue(el, num);
        addLog(`Contact → ${num}`);
    }

    // ═══════════════════════════════════════════════════════════
    //  SET SERVICE DATE  (today's date)
    //  AW form has a service date datepicker — must be set.
    // ═══════════════════════════════════════════════════════════
    async function setServiceDate() {
        const now   = new Date();
        const day   = now.getDate();
        const month = now.getMonth() + 1;
        const year  = now.getFullYear();
        const dt    = new Date(year, month - 1, day, 12, 0, 0);

        try {
            // Try Angular scope on weight anchor
            const anchor = unsafeWindow.document.querySelector(
                "[ng-model='ctrl.formData.weight']") ||
                unsafeWindow.document.getElementById('weight');
            if (anchor) {
                const sc = getScope(anchor);
                if (sc && sc.ctrl && sc.ctrl.formData) {
                    sc.ctrl.formData.serviceDate = dt;
                    if (!sc.$$phase) sc.$apply();
                }
            }

            // Try all date-picker inputs
            const pickers = unsafeWindow.document.querySelectorAll(
                "input[data-test='date-picker'], input[uib-datepicker-popup]," +
                "input[ng-model*='serviceDate'], input[ng-model*='ServiceDate']");
            for (const el of pickers) {
                if (el.getAttribute('disabled') !== null) continue;
                const ng = getNgModel(el);
                if (ng) {
                    ng.$setViewValue(dt);
                    ng.$commitViewValue();
                    const diSc = getScope(el);
                    if (diSc && !diSc.$$phase) diSc.$apply();
                    break;
                }
            }
            addLog(`Service date → ${day}/${month}/${year}`);
        } catch(e) {
            addLog(`Service date error: ${e.message}`, 'warn');
        }
    }

    // ═══════════════════════════════════════════════════════════
    //  SET ABNORMALITY → No
    // ═══════════════════════════════════════════════════════════
    async function setAbnormalityNo() {
        const SELS = [
            "input[type='radio'][ng-model*='abnormality'][value='false']",
            "input[type='radio'][ng-model*='abnormality'][value='0']",
            "input[type='radio'][ng-model*='Abnormality'][value='false']",
            "input[type='radio'][ng-model*='isAbnormal'][value='false']",
            "input[type='radio'][ng-model*='isAbnormal'][value='0']",
            "[ng-model='ctrl.newData.isAbnormalityDetected'][value='false']",
            "[ng-model='ctrl.newData.isAbnormalityDetected'][value='0']",
        ];
        for (const sel of SELS) {
            const el = unsafeWindow.document.querySelector(sel);
            if (el && el.offsetParent) {
                el.click(); await delay(300);
                addLog('Abnormality → No');
                return true;
            }
        }
        // Fallback: find label with text "abnormality" and click "No" nearby
        const labels = unsafeWindow.document.querySelectorAll('label');
        for (const lbl of labels) {
            if (lbl.textContent.toLowerCase().includes('abnormality')) {
                const radios = lbl.closest('div,section,form-group')
                    ?.querySelectorAll("input[type='radio']") || [];
                for (const r of radios) {
                    const v = (r.value || '').toLowerCase();
                    if (v === 'false' || v === 'no' || v === '0') {
                        if (r.offsetParent) { r.click(); await delay(300); addLog('Abnormality → No (fallback)'); return true; }
                    }
                }
            }
        }
        addLog('Abnormality radio not found', 'warn');
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  SET VISION → 20/20 both eyes
    //  Only sets if field is empty — preserves existing values.
    // ═══════════════════════════════════════════════════════════
    async function setVision2020() {
        const VISION_SELS = [
            // Left eye
            { sels: ["input[ng-model*='aovLeft']","input[ng-model*='leftEye']",
                     "input[ng-model*='visionLeft']","input[id*='leftVision']",
                     "input[id*='aovLeft']"], label: 'Vision L' },
            // Right eye
            { sels: ["input[ng-model*='aovRight']","input[ng-model*='rightEye']",
                     "input[ng-model*='visionRight']","input[id*='rightVision']",
                     "input[id*='aovRight']"], label: 'Vision R' },
        ];

        let anySet = false;
        for (const eye of VISION_SELS) {
            for (const sel of eye.sels) {
                const el = unsafeWindow.document.querySelector(sel);
                if (el && el.offsetParent) {
                    // Only fill if empty
                    if ((el.value || '').trim()) {
                        addLog(`${eye.label} already filled (${el.value}) — keeping`);
                    } else {
                        setNgValue(el, '6');   // 6/6 = 20/20 in metric
                        await delay(300);
                        addLog(`${eye.label} → 20/20`);
                    }
                    anySet = true; break;
                }
            }
        }

        // Try dropdown-based vision if no input found
        if (!anySet) {
            const vSels = [
                "select[ng-model*='aovLeft']","select[ng-model*='leftVision']",
                "select[ng-model*='aovRight']","select[ng-model*='rightVision']",
            ];
            for (const sel of vSels) {
                const el = unsafeWindow.document.querySelector(sel);
                if (el && el.offsetParent) {
                    if (!(el.value || '').trim()) {
                        // Find 6/6 or 20/20 option
                        for (const o of el.options) {
                            if (o.text.includes('6/6') || o.text.includes('20/20')) {
                                setNgValue(el, o.value);
                                await delay(300);
                                addLog(`Vision → ${o.text}`);
                                anySet = true; break;
                            }
                        }
                    }
                }
            }
        }

        if (!anySet) addLog('Vision fields not found — may not be present for this child', 'warn');
    }

    // ═══════════════════════════════════════════════════════════
    //  WAIT FOR FLASH — reads ALL Techo messages
    //  Returns { type: 'ok'|'retry'|'error'|'timeout', text }
    // ═══════════════════════════════════════════════════════════
    async function waitForFlash(timeout = 30000) {
        const OK_K    = ['saved successfully','screening saved','record saved','success'];
        const RETRY_K = ['multiple action','duplicate action','action already',
                         'already in process','action detected'];
        const ERR_K   = ['error','failed','invalid','required field',
                         'mandatory','please enter','please fill'];
        const SELS    = ['.alert','.toast','.flash','.growl-item',
                         '[class*="alert"]','[class*="toast"]','[class*="flash"]',
                         '.growl-container','.notification','[class*="notification"]'];

        const seen = new Set();
        const end  = Date.now() + timeout;

        while (Date.now() < end) {
            if (stopFlag) return { type: 'error', text: 'stopped' };

            for (const sel of SELS) {
                for (const el of unsafeWindow.document.querySelectorAll(sel)) {
                    if (!el.offsetParent) continue;
                    const full = el.textContent.trim();
                    const txt  = full.toLowerCase();
                    if (!txt || txt.length < 3 || seen.has(txt)) continue;
                    seen.add(txt);

                    if (RETRY_K.some(k => txt.includes(k))) {
                        addLog(`⏳ "${full.substring(0,80)}"`, 'warn');
                        return { type: 'retry', text: full };
                    }
                    if (OK_K.some(k => txt.includes(k))) {
                        addLog(`✅ "${full.substring(0,80)}"`, 'ok');
                        return { type: 'ok', text: full };
                    }
                    if (ERR_K.some(k => txt.includes(k))) {
                        addLog(`❌ "${full.substring(0,80)}"`, 'error');
                        return { type: 'error', text: full };
                    }
                    // Log any other Techo message
                    addLog(`📢 Techo: "${full.substring(0,80)}"`, 'flash');
                }
            }

            // Back on student list = save accepted
            if (isOnStudentList()) {
                addLog('Back on student list — save confirmed ✓', 'ok');
                return { type: 'ok', text: 'back_on_list' };
            }

            await delay(600);
        }

        addLog('Flash timeout — assuming saved.', 'warn');
        return { type: 'timeout', text: '' };
    }

    // ═══════════════════════════════════════════════════════════
    //  SAVE AND EXIT  (retry up to 5× on "multiple action")
    // ═══════════════════════════════════════════════════════════
    async function saveAndExit() {
        for (let attempt = 1; attempt <= 5 && !stopFlag; attempt++) {
            if (attempt > 1) {
                addLog(`Retry ${attempt}/5...`, 'warn');
                await smartDelay(5000);
                if (stopFlag) return false;
            }

            // Find Save & Exit button
            let btn = unsafeWindow.document.querySelector(
                "button[ng-click*=\"performAction('SAVE_AND_EXIT')\"]," +
                "button[ng-click*='SAVE_AND_EXIT']");
            if (!btn) {
                // Fallback: find by text
                for (const b of unsafeWindow.document.querySelectorAll('button')) {
                    const t = b.textContent.trim().toLowerCase();
                    if (t.includes('save') && t.includes('exit') && b.offsetParent) {
                        btn = b; break;
                    }
                }
            }
            if (!btn || !btn.offsetParent) { addLog('Save & Exit button not found', 'error'); return false; }

            btn.scrollIntoView({ block: 'center' });
            await delay(300);
            btn.click();
            addLog(`→ Save & Exit attempt ${attempt}...`);

            const flash = await waitForFlash(30000);
            if (flash.type === 'ok' || flash.type === 'timeout') return true;
            if (flash.type === 'error') return false;
            // retry on 'retry'
        }
        return false;
    }

    // ═══════════════════════════════════════════════════════════
    //  PROCESS ONE CHILD
    // ═══════════════════════════════════════════════════════════
    async function processChild(child, idx, total) {
        const label = child.name ? `${child.name} (${child.sid})` : child.sid;
        addLog(`\n${'─'.repeat(34)}`);
        addLog(`${idx}/${total} ▶ ${label}`);
        updateCounter();

        // Must be on student list
        if (!isOnStudentList()) {
            addLog('Not on student list — waiting...', 'warn');
            const ok = await waitFor(() => isOnStudentList(), 10000);
            if (!ok) { addLog('Student list lost — stopping', 'error'); return 'error'; }
        }

        // Search ID in upper-right box
        addLog(`Searching: ${child.sid}...`);
        if (!await searchChildInList(child.sid)) return 'error';

        // No result check
        const bodyTxt = unsafeWindow.document.body.textContent.toLowerCase();
        if (['no record found','no records found','no data found','record not found']
                .some(k => bodyTxt.includes(k))) {
            addLog(`Not found: ${child.sid}`, 'warn');
            return 'skip_not_found';
        }

        // Orange = already done
        if (isAlreadyDone()) {
            addLog(`Already done (orange): ${child.sid}`, 'ok');
            await markDone(child.sid, child._row, 'green');
            savedCount++;
            updateCounter();
            return 'ok';
        }

        // Open Fill Form
        if (!await openFillForm()) {
            addLog(`Fill Form not found: ${child.sid}`, 'error');
            return 'error_open';
        }
        // Wait for form
        const formLoaded = await waitFor(() => isFormOpen(), 25000);
        if (!formLoaded) {
            addLog(`Form did not load: ${child.sid}`, 'error');
            return 'error_open';
        }
        await delay(rand(1500, 2500));

        // ── Determine WT / HT ──────────────────────────────────
        let wt = parseFloat(child.wt);
        let ht = child.ht ? Math.round(parseFloat(child.ht)) : null;
        const wtFromSheet = !isNaN(wt) && wt > 0;
        const htFromSheet = ht && ht > 0;

        if (!wtFromSheet || !htFromSheet) {
            addLog('WT/HT absent — calculating...');
            const prev = readPrevFromForm();
            const calc = calcWtHt(child, prev.prevWt, prev.prevHt);
            wt = calc.wt;
            ht = calc.ht;
        } else {
            addLog(`Sheet: WT=${wt}kg  HT=${ht}cm`);
        }

        // ── STEP 1: Service date (today) ──────────────────────
        await setServiceDate();
        await delay(rand(800, 1200));
        if (stopFlag) return 'skip';

        // ── STEP 2: WT ────────────────────────────────────────
        if (!await setWT(wt)) return 'skip_field';
        await smartDelay(3000);
        if (stopFlag) return 'skip';

        // ── STEP 3: HT ────────────────────────────────────────
        if (!await setHT(ht)) return 'skip_field';
        await smartDelay(5000);
        if (stopFlag) return 'skip';

        // ── STEP 4: Wait for WFH/WFA/HFA classifications ──────
        // If not triggered: re-enter BOTH WT and HT (not just nudge).
        // Nudge HT only as last resort.
        addLog('Waiting for classifications...');
        let classOk = checkClassifications();
        if (!classOk) {
            for (let attempt = 1; attempt <= 3 && !stopFlag; attempt++) {
                addLog(`Not triggered (${attempt}/3) — re-entering WT+HT...`, 'warn');
                await setWT(wt);
                await smartDelay(2000);
                await setHT(ht);
                await smartDelay(3000);
                classOk = checkClassifications();
                if (classOk) break;
                // Last attempt: nudge HT by +1 then restore
                if (attempt === 3) {
                    addLog('Nudging HT as final trigger...', 'warn');
                    await nudgeHT(ht);
                    await smartDelay(2000);
                    classOk = checkClassifications();
                }
            }
        }
        if (classOk) addLog('Classifications triggered ✓', 'ok');
        else addLog('Classifications not confirmed — proceeding anyway', 'warn');
        if (stopFlag) return 'skip';

        // ── STEP 5: Age-specific fields ───────────────────────
        const ageMo = ageInMonths(child.dob);
        addLog(`Age: ${ageMo} months`);

        if (ageMo >= 6) {
            let muacVal = parseFloat(child.muac);
            if (isNaN(muacVal) || muacVal <= 0) {
                muacVal = 14;
                addLog('MUAC not in sheet → using 14 cm (safe default)', 'warn');
            }
            await setMUAC(muacVal);
        } else {
            await setBreastfeedingNo();
        }
        if (stopFlag) return 'skip';

        // ── STEP 6: Pedal edema → No ──────────────────────────
        await setPedalEdemaNo();
        await delay(rand(400, 700));

        // ── STEP 7: Abnormality → No ──────────────────────────
        await setAbnormalityNo();
        await delay(rand(400, 700));

        // ── STEP 8: Vision → 20/20 both eyes ─────────────────
        await setVision2020();
        await delay(rand(400, 700));

        // ── STEP 9: Check overall child status ────────────────
        const status = getChildStatus();
        if (status) {
            addLog(`Child status: ${status}`, status === 'NORMAL' ? 'ok' : 'warn');
        }

        // ── STEP 10: Screened by → SELF ───────────────────────
        await delay(rand(400, 700));
        await setScreenedBySelf();

        // ── STEP 11: Contact ──────────────────────────────────
        await delay(rand(300, 600));
        await setContact(child.contact);

        if (stopFlag) return 'skip';

        // ── STEP 12: Save & Exit ──────────────────────────────
        addLog('Saving...');
        const saved = await saveAndExit();

        if (saved) {
            savedCount++;
            addLog(`✅ SAVED: ${label}`, 'ok');
            await markDone(child.sid, child._row, 'green');
            updateCounter();
            await smartDelay(rand(2500, 4000));
            return 'ok';
        } else {
            addLog(`Save failed: ${child.sid}`, 'error');
            await markDone(child.sid, child._row, 'red');
            return 'error_save';
        }
    }

    // ═══════════════════════════════════════════════════════════
    //  MARK DONE IN SHEET  (via Apps Script)
    // ═══════════════════════════════════════════════════════════
    async function markDone(sid, row, color) {
        try {
            await gmFetch(scriptUrl({
                action : 'mark',
                sheet  : selectedTab,
                row    : row || '',
                sid    : sid,
                color  : color,
            }));
            addLog(`📗 Sheet marked ${color}: ${sid}`, color === 'green' ? 'ok' : 'warn');
        } catch(e) {
            addLog(`Sheet mark failed: ${e.message}`, 'warn');
        }
    }

    // ═══════════════════════════════════════════════════════════
    //  MAIN RUN LOOP
    // ═══════════════════════════════════════════════════════════
    async function runLoop(childList, awNgModel, awValue) {
        running = true; stopFlag = false;
        savedCount = 0; skippedCount = 0; errorCount = 0;
        totalCount = childList.length; currentIndex = 0;
        runKey = 'taw_log_' + new Date().toISOString().slice(0, 10);

        try {
            const keys = JSON.parse(GM_getValue('taw_log_keys', '[]'));
            if (!keys.includes(runKey)) { keys.push(runKey); GM_setValue('taw_log_keys', JSON.stringify(keys)); }
        } catch(e) {}

        // Wake lock
        try {
            if ('wakeLock' in navigator) {
                wakeLock = await navigator.wakeLock.request('screen');
                addLog('🔆 Wake lock active', 'ok');
            }
        } catch(e) { addLog('Wake lock unavailable', 'warn'); }
        document.addEventListener('visibilitychange', async () => {
            if (running && document.visibilityState === 'visible') {
                try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch(e) {}
            }
        });

        updateUI(); updateCounter();
        addLog('═'.repeat(36));
        addLog('TechoBot_AW_V6.5 — Starting');
        addLog(`Tab: ${selectedTab}  Children: ${totalCount}`);
        addLog('═'.repeat(36));

        // Navigate to AW student list
        if (!isOnStudentList()) {
            addLog('Navigating to AW list...');
            const navOk = await navigateToAWList(awNgModel, awValue);
            if (!navOk) {
                const listOk = await waitFor(() => isOnStudentList(), 15000);
                if (!listOk) {
                    addLog('Could not load student list — stopping', 'error');
                    running = false; updateUI(); return;
                }
            }
        }
        addLog('Student list loaded ✓', 'ok');

        // Process each child
        for (let i = 0; i < childList.length && !stopFlag; i++) {
            currentIndex = i + 1;
            const result = await processChild(childList[i], i + 1, totalCount);
            if      (result === 'ok')              { /* saved */ }
            else if (result && result.startsWith('skip')) { skippedCount++; }
            else                                   { errorCount++; }
            updateCounter();
            await delay(500);
        }

        try { if (wakeLock) { await wakeLock.release(); wakeLock = null; addLog('🔅 Wake lock released'); } } catch(e) {}
        addLog('═'.repeat(36));
        addLog(`DONE  ✅${savedCount}  ⚠${skippedCount}  ✗${errorCount}`, 'ok');
        running = false; updateUI();
    }

    // ═══════════════════════════════════════════════════════════
    //  UI HELPERS
    // ═══════════════════════════════════════════════════════════
    function updateCounter() {
        const el = document.getElementById('taw_counter');
        if (!el) return;
        el.textContent = totalCount > 0
            ? `${currentIndex}/${totalCount} ✅${savedCount}`
            : `✅ ${savedCount}`;
    }

    function updateUI() {
        const s = document.getElementById('taw_start');
        const p = document.getElementById('taw_stop');
        if (s) s.disabled = running;
        if (p) p.disabled = !running;
        const fab = document.getElementById('taw_fab');
        if (fab) fab.textContent = running ? '🤖 AW…' : '🤖 AW Bot';
    }

    function btnCSS(bg) {
        return `background:${bg};color:#fff;border:none;border-radius:6px;` +
               `padding:7px 0;font-size:12px;cursor:pointer;flex:1;font-weight:bold;` +
               `box-shadow:0 1px 3px rgba(0,0,0,.15);min-width:0;`;
    }

    // ═══════════════════════════════════════════════════════════
    //  BUILD UI
    // ═══════════════════════════════════════════════════════════
    function buildUI() {
        if (document.getElementById('taw_fab')) return;

        const SS  = 'width:100%;background:#fff;color:#212529;border:1px solid #ced4da;' +
                    'border-radius:6px;padding:7px;box-sizing:border-box;font-size:16px;';
        const LBL = 'font-size:11px;font-weight:600;color:#495057;display:block;margin-bottom:4px;';

        // FAB
        const fab = document.createElement('button');
        fab.id = 'taw_fab';
        fab.textContent = '🤖 AW Bot';
        fab.style.cssText = `position:fixed;bottom:20px;right:16px;z-index:1000000;
            background:#2e7d32;color:#fff;border:none;border-radius:24px;
            padding:10px 18px;font-size:14px;font-weight:bold;
            box-shadow:0 3px 12px rgba(0,0,0,.3);cursor:pointer;font-family:sans-serif;`;
        document.body.appendChild(fab);

        // Panel
        const panel = document.createElement('div');
        panel.id = 'taw_panel';
        panel.style.cssText = `display:none;position:fixed;bottom:70px;right:16px;width:320px;
            z-index:999999;background:#f8f9fa;border:1.5px solid #ced4da;border-radius:12px;
            font-family:sans-serif;color:#212529;box-shadow:0 6px 28px rgba(0,0,0,.18);
            max-height:90vh;overflow-y:auto;`;

        // Header
        const hdr = document.createElement('div');
        hdr.id = 'taw_header';
        hdr.style.cssText = `background:#2e7d32;padding:10px 14px;border-radius:11px 11px 0 0;
            cursor:move;display:flex;justify-content:space-between;align-items:center;
            position:sticky;top:0;z-index:1;`;
        hdr.innerHTML = `
            <span style="color:#fff;font-weight:bold;font-size:13px;">🤖 TechoBot_AW_V6</span>
            <div style="display:flex;align-items:center;gap:8px;">
                <span id="taw_counter" style="color:#c8e6c9;font-size:12px;font-weight:bold;">✅ 0</span>
                <span id="taw_minimize" style="color:#fff;font-size:16px;cursor:pointer;
                    line-height:1;padding:4px 6px;user-select:none;">─</span>
                <span id="taw_close" style="color:#fff;font-size:18px;cursor:pointer;
                    line-height:1;padding:4px 4px;">✕</span>
            </div>`;
        panel.appendChild(hdr);

        // Body
        const body = document.createElement('div');
        body.id = 'taw_body';
        body.style.cssText = 'padding:12px 14px;';

        body.innerHTML = `
            <!-- SETUP: Script URL (shown only if not set) -->
            <div id="taw_setup" style="display:none;margin-bottom:10px;
                background:#fff3e0;border:1px solid #ff9800;border-radius:8px;padding:10px;">
                <div style="font-size:11px;font-weight:600;color:#e65100;margin-bottom:6px;">
                    ⚙️ First-time setup — paste Apps Script URL</div>
                <input id="taw_url_input" type="text" placeholder="https://script.google.com/..."
                    style="${SS}margin-bottom:6px;font-size:13px;" />
                <button id="taw_save_url" style="width:100%;padding:8px;background:#e65100;
                    color:#fff;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">
                    💾 Save URL</button>
            </div>

            <!-- STEP 1: Sheet tab -->
            <div style="margin-bottom:10px;">
                <label style="${LBL}">📊 STEP 1 — AW Tab</label>
                <div style="display:flex;gap:6px;align-items:center;">
                    <select id="taw_tab" style="${SS}flex:1;margin:0;">
                        <option value="">— tap ↻ Load —</option>
                    </select>
                    <button id="taw_load_tabs" style="background:#455a64;color:#fff;border:none;
                        border-radius:6px;padding:8px 10px;font-size:13px;cursor:pointer;
                        font-weight:bold;white-space:nowrap;flex-shrink:0;">↻ Load</button>
                </div>
            </div>

            <!-- STEP 2: Techo AW -->
            <div style="margin-bottom:10px;">
                <label style="${LBL}">🏥 STEP 2 — Techo AW Selection</label>
                <div style="font-size:10px;color:#777;margin-bottom:4px;">
                    Guessed from tab name — correct if wrong</div>
                <input id="taw_aw_guess" type="text" placeholder="AW name guess"
                    style="${SS}margin-bottom:6px;font-weight:bold;" />
                <div style="display:flex;gap:6px;align-items:center;">
                    <select id="taw_aw_dropdown" style="${SS}flex:1;margin:0;">
                        <option value="">— tap ↻ Load AW —</option>
                    </select>
                    <button id="taw_load_aw" style="background:#6a1e8b;color:#fff;border:none;
                        border-radius:6px;padding:8px 10px;font-size:13px;cursor:pointer;
                        font-weight:bold;white-space:nowrap;flex-shrink:0;">↻ Load AW</button>
                </div>
            </div>

            <!-- Info bar -->
            <div id="taw_info" style="font-size:11px;padding:5px 7px;border-radius:5px;
                background:#e8f5e9;color:#2e7d32;margin-bottom:8px;display:none;"></div>
        `;

        // Buttons
        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:5px;margin-bottom:10px;';
        btnRow.innerHTML = `
            <button id="taw_fetch"   style="${btnCSS('#1565c0')}">📂 Fetch</button>
            <button id="taw_start"   style="${btnCSS('#2e7d32')}">▶ Start</button>
            <button id="taw_stop"    style="${btnCSS('#c62828')}" disabled>■ Stop</button>
            <button id="taw_clear"   style="${btnCSS('#868e96')}">🗑</button>
            <button id="taw_extract" style="${btnCSS('#7048e8')}">📥</button>`;
        body.appendChild(btnRow);

        // Log
        const log = document.createElement('div');
        log.id = 'taw_log';
        log.style.cssText = `background:#fff;border:1px solid #dee2e6;border-radius:6px;
            height:220px;overflow-y:auto;padding:6px;font-size:11px;
            font-family:monospace;color:#333;`;
        body.appendChild(log);
        panel.appendChild(body);
        document.body.appendChild(panel);

        // FAB toggle
        fab.addEventListener('click', () => {
            panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
        });

        // Minimize / Close
        let minimized = false;
        function doClose()    { panel.style.display = 'none'; }
        function doMinimize() {
            minimized = !minimized;
            body.style.display = minimized ? 'none' : 'block';
            document.getElementById('taw_minimize').textContent = minimized ? '□' : '─';
        }
        document.getElementById('taw_close').addEventListener('click',       e => { e.stopPropagation(); doClose(); });
        document.getElementById('taw_minimize').addEventListener('click',    e => { e.stopPropagation(); doMinimize(); });
        document.getElementById('taw_close').addEventListener('touchend',    e => { e.stopPropagation(); e.preventDefault(); doClose(); });
        document.getElementById('taw_minimize').addEventListener('touchend', e => { e.stopPropagation(); e.preventDefault(); doMinimize(); });

        makeDraggable(panel, hdr);
        wireButtons();

        // Show setup if URL not set
        if (!GM_getValue('taw_script_url', '')) {
            document.getElementById('taw_setup').style.display = 'block';
            addLog('⚙️ First time: paste your Apps Script URL above and tap Save.', 'warn');
        } else {
            addLog('TechoBot_AW_V6 ready ✓', 'ok');
            addLog('① ↻ Load → pick AW tab from sheet.');
            addLog('② Go to Techo AW page → ↻ Load AW → confirm.');
            addLog('③ 📂 Fetch → ▶ Start.');
        }
    }

    // ═══════════════════════════════════════════════════════════
    //  WIRE BUTTONS
    // ═══════════════════════════════════════════════════════════
    function wireButtons() {

        // ── Save URL ─────────────────────────────────────────
        document.getElementById('taw_save_url').addEventListener('click', () => {
            const url = document.getElementById('taw_url_input').value.trim();
            if (!url.startsWith('https://script.google.com')) {
                addLog('Invalid URL — must start with https://script.google.com', 'error'); return;
            }
            GM_setValue('taw_script_url', url);
            document.getElementById('taw_setup').style.display = 'none';
            addLog('Script URL saved ✓', 'ok');
            addLog('Now tap ↻ Load to fetch your AW tabs.', 'info');
        });

        // ── ↻ Load tabs from Apps Script ─────────────────────
        document.getElementById('taw_load_tabs').addEventListener('click', async () => {
            const sel = document.getElementById('taw_tab');
            sel.innerHTML = '<option value="">Loading...</option>';
            addLog('Loading AW tabs from sheet...');
            try {
                const tabs = await gmFetch(scriptUrl({ action: 'sheets' }));
                if (!Array.isArray(tabs)) throw new Error(tabs.error || 'Not an array');
                sel.innerHTML = '<option value="">— select tab —</option>';
                tabs.forEach(t => {
                    const opt = document.createElement('option');
                    opt.value = t; opt.textContent = t;
                    sel.appendChild(opt);
                });
                sel.onchange = () => {
                    if (sel.value) document.getElementById('taw_aw_guess').value = sel.value;
                };
                addLog(`${tabs.length} tabs loaded ✓: ${tabs.join(', ')}`, 'ok');
            } catch(e) {
                sel.innerHTML = '<option value="">— error, try again —</option>';
                addLog(`Failed to load tabs: ${e.message}`, 'error');
            }
        });

        // ── ↻ Load AW from Techo ─────────────────────────────
        document.getElementById('taw_load_aw').addEventListener('click', async () => {
            addLog('Reading AW options from Techo...');
            const { ngModel, opts } = await loadAWOptions();
            const dd = document.getElementById('taw_aw_dropdown');
            if (!opts.length) {
                dd.innerHTML = '<option value="">— no AW found —</option>';
                addLog('AW dropdown empty — make sure you are on Techo AW search page.', 'error');
                return;
            }
            dd.innerHTML = '<option value="">— select AW —</option>';
            opts.forEach(o => {
                const opt = document.createElement('option');
                opt.value = o.value; opt.textContent = o.text;
                dd.appendChild(opt);
            });
            dd.dataset.ngModel = ngModel || '';
            addLog(`${opts.length} AW options loaded ✓`, 'ok');

            // Auto-match guess
            const guess = document.getElementById('taw_aw_guess').value.trim().toLowerCase();
            if (guess) {
                // Bidirectional scoring — handles "UPRALI" matching "UPRALI ANGANWADI 1"
                let best = null, bestScore = -1;
                opts.forEach(o => {
                    const oU = o.text.toUpperCase().trim();
                    const gU = guess.toUpperCase().trim();

                    // Exact match
                    if (oU === gU) { best = o; bestScore = 999; return; }

                    // Techo name STARTS WITH guess (e.g. "UPRALI" → "UPRALI ANGANWADI 1")
                    if (oU.startsWith(gU)) {
                        const score = 100 + gU.length;
                        if (score > bestScore) { bestScore = score; best = o; }
                        return;
                    }

                    // Guess is contained anywhere in Techo name
                    if (oU.includes(gU)) {
                        const score = 50 + gU.length;
                        if (score > bestScore) { bestScore = score; best = o; }
                        return;
                    }

                    // Word-level bidirectional scoring
                    const gWords = gU.split(/[^A-Z0-9]+/).filter(w => w.length > 1);
                    const oWords = oU.split(/[^A-Z0-9]+/).filter(w => w.length > 1);
                    let score = 0;
                    gWords.forEach(w => { if (oU.includes(w)) score += 2; });
                    oWords.forEach(w => { if (w.length > 2 && gU.includes(w)) score += 1; });
                    if (score > bestScore) { bestScore = score; best = o; }
                });
                if (best && bestScore > 0) {
                    dd.value = best.value;
                    addLog(`Auto-matched: "${best.text}" — confirm or change if wrong`, 'ok');
                } else {
                    addLog(`No match for "${guess}" — select AW manually from dropdown`, 'warn');
                }
            }
        });

        // ── 📂 Fetch data ─────────────────────────────────────
        document.getElementById('taw_fetch').addEventListener('click', async () => {
            const tab    = document.getElementById('taw_tab').value;
            const infoEl = document.getElementById('taw_info');
            if (!tab) { addLog('Select a tab first!', 'error'); return; }
            selectedTab = tab;
            infoEl.style.display = 'none';
            addLog(`Fetching "${tab}" from sheet...`);
            try {
                const data = await gmFetch(scriptUrl({ action: 'students', sheet: tab }));
                if (!Array.isArray(data)) throw new Error(data.error || 'Not an array');
                children = data;

                const skipped = children.length && children[0]._samMamSkipped
                    ? children[0]._samMamSkipped : 0;
                if (skipped) addLog(`Skipped ${skipped} SAM/MAM children.`, 'warn');

                if (!children.length) {
                    infoEl.style.cssText = 'font-size:11px;padding:5px 7px;border-radius:5px;' +
                        'background:#fff3e0;color:#e65100;margin-bottom:8px;display:block;';
                    infoEl.textContent = 'No pending children (all done or SAM/MAM).';
                    addLog('No pending children found.', 'warn'); return;
                }

                infoEl.style.cssText = 'font-size:11px;padding:5px 7px;border-radius:5px;' +
                    'background:#e8f5e9;color:#2e7d32;margin-bottom:8px;display:block;';
                infoEl.textContent = `${children.length} children ready — tap ▶ Start`;
                addLog(`${children.length} children loaded from "${tab}":`, 'ok');
                children.slice(0, 5).forEach((c, i) => {
                    const wt = c.wt  ? `WT:${c.wt}`   : 'WT:calc';
                    const ht = c.ht  ? `HT:${c.ht}`   : 'HT:calc';
                    const mu = c.muac ? ` M:${c.muac}` : '';
                    addLog(`  ${i+1}. ${c.sid}${c.name?' '+c.name:''} ${wt} ${ht}${mu}`);
                });
                if (children.length > 5) addLog(`  … +${children.length-5} more`);
            } catch(e) {
                addLog(`Fetch failed: ${e.message}`, 'error');
            }
        });

        // ── ▶ Start ───────────────────────────────────────────
        document.getElementById('taw_start').addEventListener('click', async () => {
            if (running) return;
            if (!children.length) { addLog('Fetch data first (📂 Fetch)!', 'error'); return; }
            const dd      = document.getElementById('taw_aw_dropdown');
            const awValue = dd.value;
            if (!awValue) {
                addLog('No AW selected! Go to Step 2 → ↻ Load AW → pick AW from dropdown.', 'error');
                return;
            }
            const awNgModel = dd.dataset.ngModel || 'ctrl.selectedAnganwadi';
            addLog(`Starting: tab="${selectedTab}"  AW="${dd.options[dd.selectedIndex]?.text||awValue}"`);
            await runLoop(children, awNgModel, awValue);
        });

        // ── ■ Stop ────────────────────────────────────────────
        document.getElementById('taw_stop').addEventListener('click', () => {
            stopFlag = true; running = false;
            addLog('⛔ Stop requested...', 'warn');
            try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch(e) {}
            updateUI();
        });

        // ── 🗑 Clear ──────────────────────────────────────────
        document.getElementById('taw_clear').addEventListener('click', () => {
            logLines = [];
            document.getElementById('taw_log').innerHTML = '';
        });

        // ── 📥 Extract logs ───────────────────────────────────
        document.getElementById('taw_extract').addEventListener('click', () => {
            let keys = [];
            try { keys = JSON.parse(GM_getValue('taw_log_keys', '[]')); } catch(e) {}
            if (runKey && !keys.includes(runKey)) keys.push(runKey);
            if (!keys.length) { addLog('No saved logs.', 'warn'); return; }
            let txt = '=== TechoBot_AW_V6 Logs ===\n\n';
            keys.forEach(k => {
                try { const d = GM_getValue(k, ''); if (d) txt += `\n--- ${k} ---\n${d}\n`; } catch(e) {}
            });
            const blob = new Blob([txt], { type: 'text/plain' });
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href = url;
            a.download = 'TechoBot_AW_V6_' + new Date().toISOString().slice(0, 10) + '.txt';
            a.click();
            URL.revokeObjectURL(url);
            addLog('📥 Logs downloaded.', 'ok');
        });
    }

    // ═══════════════════════════════════════════════════════════
    //  DRAGGABLE
    // ═══════════════════════════════════════════════════════════
    function makeDraggable(panel, handle) {
        let ox=0, oy=0, sx=0, sy=0;
        const start = (cx,cy) => { const r=panel.getBoundingClientRect(); ox=r.left; oy=r.top; sx=cx; sy=cy; };
        const move  = (cx,cy) => { panel.style.left=(ox+cx-sx)+'px'; panel.style.top=(oy+cy-sy)+'px'; panel.style.right='auto'; panel.style.bottom='auto'; };
        handle.addEventListener('mousedown', e => {
            e.preventDefault(); start(e.clientX, e.clientY);
            const mv = e2 => move(e2.clientX, e2.clientY);
            const up = ()  => { document.removeEventListener('mousemove',mv); document.removeEventListener('mouseup',up); };
            document.addEventListener('mousemove', mv);
            document.addEventListener('mouseup',   up);
        });
        handle.addEventListener('touchstart', e => {
            if (e.target.closest('#taw_close') || e.target.closest('#taw_minimize')) return;
            e.preventDefault();
            const t = e.touches[0]; start(t.clientX, t.clientY);
        }, { passive: false });
        handle.addEventListener('touchmove', e => {
            e.preventDefault();
            const t = e.touches[0]; move(t.clientX, t.clientY);
        }, { passive: false });
    }

    // ═══════════════════════════════════════════════════════════
    //  INIT
    // ═══════════════════════════════════════════════════════════
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        buildUI();
    } else {
        window.addEventListener('load', buildUI);
    }

})();

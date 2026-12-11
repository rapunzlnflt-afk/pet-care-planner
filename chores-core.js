/* Pawfolio — To-Do List core (v3.63.0; called Pet Chores in v3.62.0)
   Shared by the owner screen in index.html, the family link page (chores.html)
   and the demo. Keep this file byte-identical in pet-care-planner-demo.
   File names, storage keys and server names keep the old "chores" wording so
   existing links and data keep working.

   - Scheduling: every day at one or more times (each time is its own check-off),
     every N days, or once a week. Times are household-local (owner's time zone).
   - Rendering: Today (Overdue / Due now / Later today / Done) with Done, Skip
     (with a reason) and Undo, and Activity: the last 7 days, day by day, each
     due chore Done / Skipped / Missed, plus this week's counts.
   - mountOwner(): the owner's Today / Activity / Chores / Family screens.
     Owner data lives on the phone (key pawfolioChores, in Save My Data backups,
     last 7 days of check-offs);
     syncOwner() pushes chores + people to the server and pulls check-offs.
   - mountMember(): the family link page, check-off only.
   Nothing here touches localStorage directly; hosts pass load/save. */
(function(){
  'use strict';
  var C = window.PawfolioChores = window.PawfolioChores || {};
  C.version = '3.63.0';
  var COLORS = C.COLORS = ['#5B5BD6', '#d6457a', '#2f9e65', '#d9822b', '#3182ce', '#805ad5', '#319795', '#b7791f'];
  var ICONS = C.ICONS = ['🍽️', '💧', '🐾', '🧹', '🐕', '💊', '🛁', '🪥', '🛏️', '🐟', '🗑️', '✂️'];
  var DAYS = C.DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var UNDO_MS = 5 * 60 * 1000;     // family links: same window as dose undo
  var HISTORY_DAYS = 7;            // today + 6 days back: what links see, what the owner keeps
  // Skip reasons. Codes are stored on the server (migration 0015); `short` is
  // what history shows. "other" needs a typed note (up to NOTE_MAX).
  var REASONS = C.REASONS = [
    { code: 'weather', label: 'Bad weather', short: 'Bad weather' },
    { code: 'sick', label: 'Pet not feeling well', short: 'Pet not feeling well' },
    { code: 'vet', label: 'Vet\u2019s instructions', short: 'Vet\u2019s instructions' },
    { code: 'away', label: 'Pet is away (boarding, groomer, vet)', short: 'Pet is away' },
    { code: 'supplies', label: 'Ran out of food or supplies', short: 'Ran out of supplies' },
    { code: 'not_needed', label: 'Not needed today', short: 'Not needed today' },
    { code: 'other', label: 'Other', short: 'Other' }
  ];
  var NOTE_MAX = C.NOTE_MAX = 60;

  /* ---------------- utilities ---------------- */
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function localTz(){ try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch(e){ return 'UTC'; } }
  var fmtCache = {};
  function partsIn(tz, ms){
    var f = fmtCache[tz];
    if(!f){
      try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
      catch(e){ f = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
      fmtCache[tz] = f;
    }
    var o = {}; f.formatToParts(new Date(ms)).forEach(function(p){ o[p.type] = p.value; });
    var h = +o.hour; if(h === 24) h = 0;
    return { day: o.year + '-' + o.month + '-' + o.day, min: h * 60 + (+o.minute) };
  }
  function dayIn(tz, ms){ return partsIn(tz, ms == null ? Date.now() : ms).day; }
  function utc(day){ return Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)); }
  function addDays(day, n){ return new Date(utc(day) + n * 86400000).toISOString().slice(0, 10); }
  function dayDiff(a, b){ return Math.round((utc(b) - utc(a)) / 86400000); }
  function dow(day){ return new Date(utc(day)).getUTCDay(); }
  function hmMin(hm){ var p = String(hm || '0:0').split(':'); return (+p[0]) * 60 + (+p[1] || 0); }
  function fmtHM(hm){ var p = String(hm).split(':'); return new Date(Date.UTC(2000, 0, 1, +p[0], +p[1] || 0)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }); }
  function fmtClock(ms, tz){ try { return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch(e){ return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } }
  function dateLong(day){ return new Date(utc(day)).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }); }
  function dayLabel(day, today){
    var d = dayDiff(day, today);
    if(d === 0) return 'Today';
    if(d === 1) return 'Yesterday';
    return new Date(utc(day)).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  function ago(iso){
    if(!iso) return '';
    var m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if(m < 2) return 'just now';
    if(m < 60) return m + ' min ago';
    var h = Math.round(m / 60); if(h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    var d = Math.round(h / 24); return d + (d === 1 ? ' day ago' : ' days ago');
  }
  function andList(a){ a = a.filter(Boolean); return a.length <= 1 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' & ' + a[a.length - 1]; }
  function b64url(bytes){ var s = ''; for(var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function newToken(){ return b64url(crypto.getRandomValues(new Uint8Array(32))); }
  function sha256Hex(str){
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function(buf){
      return Array.prototype.map.call(new Uint8Array(buf), function(b){ return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  function reasonOf(code){ for(var i = 0; i < REASONS.length; i++) if(REASONS[i].code === code) return REASONS[i]; return null; }
  // "Bad weather", or the typed note for Other.
  function reasonText(d){
    var r = reasonOf(d && d.reason);
    if(d && d.note && (!r || r.code === 'other')) return d.note;
    return r ? r.short : 'No reason given';
  }
  C.reasonText = reasonText;
  // Family link heading, from the household's pets.
  C.petHeading = function(pets){
    pets = (pets || []).filter(Boolean);
    if(!pets.length) return 'Today\u2019s to-do';
    if(pets.length > 3) return 'For the fur-kids today';
    return 'For ' + andList(pets) + ' today';
  };
  function alreadyMsg(e, tz){
    if(e.status === 'skipped') return 'Already skipped by ' + (e.label || e.name || 'someone') + ' · ' + reasonText(e);
    return 'Already done by ' + (e.label || e.name || 'someone') + (e.at ? ' at ' + fmtClock(e.at, tz) : '');
  }
  C.util = { esc: esc, uid: uid, dayIn: dayIn, addDays: addDays, dayDiff: dayDiff, fmtHM: fmtHM, fmtClock: fmtClock, localTz: localTz, newToken: newToken, sha256Hex: sha256Hex, andList: andList };

  /* ---------------- scheduling ---------------- */
  function isDue(c, day){
    if(!c) return false;
    if(c.freq === 'daily') return !!(c.slots && c.slots.length);
    if(c.freq === 'weekly') return dow(day) === +c.weekday;
    if(c.freq === 'every'){ var n = +c.everyN || 2, d = dayDiff(c.start || day, day); return d >= 0 && d % n === 0; }
    return false;
  }
  C.isDue = isDue;
  function freqText(c){
    if(c.freq === 'daily'){ var n = (c.slots || []).length; return n === 1 ? 'Daily · ' + fmtHM(c.slots[0].time) : n + '× a day'; }
    if(c.freq === 'weekly') return 'Every ' + DAYS[+c.weekday];
    return 'Every ' + c.everyN + ' days';
  }
  C.freqText = freqText;

  // vm: { tz, today, nowMin, me, owner, pets[], people[{key,label,color,owner}],
  //       chores[{id,name,icon,pet,freq,slots,everyN,weekday,start,who}],
  //       done[{id,chore,slot,day,by,label,at(ms),mine,canUndo,status:'done'|'skipped',reason,note}] }
  //       chores[].from: first day "Missed" may show (added / schedule changed)
  function tasks(vm){
    var out = [];
    vm.chores.forEach(function(c){
      if(!isDue(c, vm.today)) return;
      var slots = c.freq === 'daily' ? c.slots : [{ label: '', time: null }];
      slots.forEach(function(s, i){
        var e = null;
        vm.done.forEach(function(d){ if(d.chore === c.id && d.slot === i && d.day === vm.today && !e) e = d; });
        var st;
        if(e) st = e.status === 'skipped' ? 'skipped' : 'done';
        else if(!s.time) st = 'due';
        else { var t = hmMin(s.time); st = vm.nowMin >= t + 60 ? 'late' : vm.nowMin >= t - 60 ? 'due' : 'later'; }
        out.push({ c: c, slot: i, s: s, e: e, state: st, sort: s.time ? hmMin(s.time) : -1 });
      });
    });
    return out.sort(function(a, b){ return a.sort - b.sort; });
  }
  C.tasks = tasks;

  /* ---------------- rendering ---------------- */
  function person(vm, key){ for(var i = 0; i < vm.people.length; i++) if(vm.people[i].key === key) return vm.people[i]; return null; }
  function chip(vm, key){
    var m = key ? person(vm, key) : null;
    if(!m) return '<span class="pfc-pill pfc-any">Anyone</span>';
    return '<span class="pfc-pill" style="background:' + m.color + '1f;color:' + m.color + '"><span class="pfc-dot" style="background:' + m.color + '">' + esc(m.label.charAt(0)) + '</span>' + esc(m.label) + '</span>';
  }
  function lastDone(vm, id){ var best = null; vm.done.forEach(function(d){ if(d.chore === id && d.status !== 'skipped' && (!best || d.at > best.at)) best = d; }); return best; }
  function doneText(e, tz, sep){
    if(e.status === 'skipped') return 'Skipped by ' + esc(e.label || 'someone') + ' · ' + esc(reasonText(e)) + ' · ' + fmtClock(e.at, tz);
    return 'Done by ' + esc(e.label || 'someone') + sep + fmtClock(e.at, tz);
  }
  function row(vm, t, opt){
    var c = t.c, sub = [esc(c.pet || 'All pets')], status, btn = '';
    sub.push(t.s.time ? fmtHM(t.s.time) : esc(freqText(c)));
    if(t.state === 'done' || t.state === 'skipped'){
      status = (t.state === 'done' ? '✓ ' : '') + doneText(t.e, vm.tz, ' at ');
      if(t.e.canUndo) btn = '<button type="button" class="pfc-undo" data-pfc-undo="' + esc(t.e.id) + '">Undo</button>';
    } else {
      status = t.state === 'late' ? 'Overdue' : t.state === 'due' ? 'Due now' : 'Coming up at ' + fmtHM(t.s.time);
      if(!t.s.time){ var ld = lastDone(vm, c.id); if(ld){ var dd = dayDiff(ld.day, vm.today); status += ' · last done ' + (dd === 0 ? 'today' : dd === 1 ? 'yesterday' : dd + ' days ago'); } }
      var key = c.id + '|' + t.slot, busy = opt.busy && opt.busy[key];
      btn = '<div class="pfc-btns"><button type="button" class="pfc-done" data-pfc-done="' + esc(key) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? '…' : 'Done') + '</button>' +
        '<button type="button" class="pfc-skip" data-pfc-skip="' + esc(key) + '"' + (busy ? ' disabled' : '') + '>Skip</button></div>';
    }
    return '<div class="pfc-row is-' + t.state + '"><div class="pfc-ico" aria-hidden="true">' + esc(c.icon || '🐾') + '</div>' +
      '<div class="pfc-body"><div class="pfc-name">' + esc(c.name) + (t.s.label ? ' <span class="pfc-slot">· ' + esc(t.s.label) + '</span>' : '') + '</div>' +
      '<div class="pfc-sub">' + sub.join(' · ') + (t.state === 'done' || t.state === 'skipped' ? '' : ' ' + chip(vm, c.who)) + '</div>' +
      '<div class="pfc-status">' + status + '</div></div>' + btn + '</div>';
  }
  function section(title, meta, body){ return '<div class="pfc-sec"><h3>' + esc(title) + '</h3>' + (meta ? '<span>' + esc(meta) + '</span>' : '') + '</div>' + body; }
  function renderToday(vm, opt){
    opt = opt || {};
    var all = tasks(vm);
    var late = all.filter(function(t){ return t.state === 'late'; });
    var due = all.filter(function(t){ return t.state === 'due'; });
    var later = all.filter(function(t){ return t.state === 'later'; });
    var done = all.filter(function(t){ return t.state === 'done' || t.state === 'skipped'; }).sort(function(a, b){ return b.e.at - a.e.at; });
    var nSkip = done.filter(function(t){ return t.state === 'skipped'; }).length;
    var r = function(t){ return row(vm, t, opt); };
    var h = '<div class="pfc-sum"><div class="pfc-late"><b>' + late.length + '</b><span>Overdue</span></div>' +
      '<div><b>' + (late.length + due.length + later.length) + '</b><span>Still to do</span></div>' +
      '<div class="pfc-ok"><b>' + (done.length - nSkip) + '</b><span>Done today</span>' + (nSkip ? '<span class="pfc-sumx">' + nSkip + ' skipped</span>' : '') + '</div></div>';
    if(!all.length) return h + '<div class="pfc-empty">' + (vm.chores.length ? 'Nothing is scheduled for today.' : (opt.emptyHtml || 'No chores yet.')) + '</div>';
    if(late.length) h += section('Overdue', '', '<div class="pfc-list">' + late.map(r).join('') + '</div>');
    h += section('Due now', '', due.length ? '<div class="pfc-list">' + due.map(r).join('') + '</div>' : '<div class="pfc-empty">' + (late.length ? 'Nothing else due right now.' : 'All caught up for now. Nice work.') + '</div>');
    h += section('Later today', '', later.length ? '<div class="pfc-list">' + later.map(r).join('') + '</div>' : '<div class="pfc-empty">Nothing else scheduled today.</div>');
    var shown = opt.allDone ? done : done.slice(0, 3);
    h += section(nSkip ? 'Done & skipped' : 'Done', done.length ? done.length + ' of ' + all.length : '',
      (done.length ? '<div class="pfc-list">' + shown.map(r).join('') + '</div>' : '<div class="pfc-empty">Nothing checked off yet today.</div>') +
      (done.length > 3 ? '<button type="button" class="pfc-more" data-pfc-toggle="allDone">' + (opt.allDone ? 'Show less' : 'Show all ' + done.length) + '</button>' : ''));
    return h;
  }

  // First day a chore can show "Missed": when it was added or its schedule last
  // changed. Without that (older data), its first check-off in view, else today.
  function fromDay(vm, c){
    if(c.from && /^\d{4}-\d{2}-\d{2}$/.test(c.from)) return c.from;
    var f = vm.today; vm.done.forEach(function(d){ if(d.chore === c.id && d.day < f) f = d.day; });
    return f;
  }
  // Every check-off that was due on a day, or was made that day: [{c, slot, s, e, state}]
  // state: done | skipped | missed (past days) | late | due | later (today).
  function dayItems(vm, day){
    var out = [], isToday = day === vm.today;
    vm.chores.forEach(function(c){
      var idx = {}, due = day >= fromDay(vm, c) && isDue(c, day);
      if(due) (c.freq === 'daily' ? c.slots : [0]).forEach(function(_, i){ idx[i] = true; });
      vm.done.forEach(function(d){ if(d.chore === c.id && d.day === day) idx[d.slot] = true; });
      Object.keys(idx).forEach(function(k){
        var i = +k, s = (c.freq === 'daily' ? c.slots[i] : null) || { label: '', time: null }, e = null;
        vm.done.forEach(function(d){ if(d.chore === c.id && d.slot === i && d.day === day && !e) e = d; });
        var st;
        if(e) st = e.status === 'skipped' ? 'skipped' : 'done';
        else if(!isToday) st = 'missed';
        else if(!s.time) st = 'due';
        else { var tm = hmMin(s.time); st = vm.nowMin >= tm + 60 ? 'late' : vm.nowMin >= tm - 60 ? 'due' : 'later'; }
        out.push({ c: c, slot: i, s: s, e: e, state: st, sort: s.time ? hmMin(s.time) : -1 });
      });
    });
    return out.sort(function(a, b){ return a.sort - b.sort || (a.c.name < b.c.name ? -1 : 1); });
  }
  C.dayItems = dayItems;
  var STATE_TEXT = { missed: 'Missed', late: 'Overdue', due: 'Due now' };
  function renderActivity(vm, opt){
    opt = opt || {};
    var since = addDays(vm.today, -(HISTORY_DAYS - 1)), counts = {}, max = 1, skips = {}, nSkip = 0, nMissed = 0;
    vm.people.forEach(function(p){ counts[p.key] = 0; });
    var days = []; for(var i = 0; i < HISTORY_DAYS; i++) days.push(addDays(vm.today, -i));
    var perDay = days.map(function(day){ return dayItems(vm, day); });
    perDay.forEach(function(list){ list.forEach(function(t){
      if(t.state === 'done' && counts[t.e.by] != null){ counts[t.e.by]++; if(counts[t.e.by] > max) max = counts[t.e.by]; }
      if(t.state === 'skipped'){ nSkip++; var k = reasonText(t.e); if(t.e.reason === 'other') k = 'Other'; skips[k] = (skips[k] || 0) + 1; }
      if(t.state === 'missed') nMissed++;
    }); });
    var sk = Object.keys(skips).sort(function(a, b){ return skips[b] - skips[a]; });
    var h = section('This week', 'Done, last 7 days', '<div class="pfc-card pfc-tally">' + vm.people.map(function(p){
      return '<div class="pfc-trow"><span class="pfc-tn">' + esc(p.label) + '</span><span class="pfc-bar"><i style="width:' + Math.round(counts[p.key] / max * 100) + '%;background:' + p.color + '"></i></span><span class="pfc-tc">' + counts[p.key] + '</span></div>';
    }).join('') +
      (nSkip || nMissed ? '<div class="pfc-wk">' +
        (nSkip ? '<div><b>' + nSkip + ' skipped</b> · ' + sk.map(function(k){ return esc(k) + ' ' + skips[k]; }).join(' · ') + '</div>' : '') +
        (nMissed ? '<div class="pfc-wk-miss"><b>' + nMissed + ' missed</b></div>' : '') + '</div>' : '') + '</div>');
    var f = '';
    days.forEach(function(day, di){
      var list = perDay[di];
      if(day < since) return;
      var nd = 0, ns = 0, nm = 0, left = 0;
      list.forEach(function(t){ if(t.state === 'done') nd++; else if(t.state === 'skipped') ns++; else if(t.state === 'missed') nm++; else left++; });
      var key = 'd:' + day, open = (di === 0) !== !!opt[key];
      var sum = list.length ? [nd + ' done'].concat(ns ? [ns + ' skipped'] : [], nm ? ['<span class="pfc-miss">' + nm + ' missed</span>'] : [], left ? [left + ' to go'] : []).join(' · ') : 'Nothing due';
      f += '<div class="pfc-day' + (open ? ' is-open' : '') + '"><button type="button" class="pfc-dhead" data-pfc-toggle="' + key + '" aria-expanded="' + open + '"><span class="pfc-dname">' + esc(dayLabel(day, vm.today)) + '</span>' +
        '<span class="pfc-dsum">' + sum + '</span><span class="pfc-chev" aria-hidden="true">' + (open ? '▾' : '▸') + '</span></button>';
      if(open){
        // Today: only what's happened (and overdue); the rest is on the Today tab.
        var rest = 0;
        if(day === vm.today) list = list.filter(function(t){ if(t.state === 'due' || t.state === 'later'){ rest++; return false; } return true; });
        f += list.length || rest ? '<div class="pfc-dlist">' + list.map(function(t){
          var c = t.c, st, dot = '';
          if(t.e){ var m = person(vm, t.e.by); dot = '<span class="pfc-dot" style="background:' + (m ? m.color : '#94a3b8') + '">' + esc((t.e.label || '?').charAt(0)) + '</span>'; st = doneText(t.e, vm.tz, ' · '); }
          else st = STATE_TEXT[t.state] || ('Later · ' + fmtHM(t.s.time));
          return '<div class="pfc-ai is-' + t.state + '"><span class="pfc-aico" aria-hidden="true">' + esc(c.icon || '🐾') + '</span><div class="pfc-abody"><div class="pfc-aname">' + esc(c.name) + (t.s.label ? ' <span class="pfc-slot">· ' + esc(t.s.label) + '</span>' : '') + '</div>' +
            '<div class="pfc-ast">' + dot + st + '</div></div></div>';
        }).join('') + (rest ? '<div class="pfc-ai pfc-anone">' + rest + ' more still to do today.</div>' : '') + '</div>' : '<div class="pfc-dlist"><div class="pfc-ai pfc-anone">Nothing was due.</div></div>';
      }
      f += '</div>';
    });
    h += section('Day by day', opt.feedMeta || '', '<div class="pfc-card pfc-days">' + f + '</div>');
    return h;
  }
  C.renderToday = renderToday;
  C.renderActivity = renderActivity;

  /* ---------------- styles ---------------- */
  var CSS = [
    '.pfc{--pfc-accent:#5B5BD6;--pfc-card:#fff;--pfc-text:#2d3748;--pfc-muted:#64748b;--pfc-border:#e2e8f0;--pfc-soft:#eeeefc;--pfc-ok:#2f9e65;--pfc-ok-soft:#e7f6ee;--pfc-warn:#b7791f;--pfc-warn-soft:#fdf3e1;--pfc-bad:#c53030;--pfc-chip:#f1f5f9;--pfc-field:#fff;--pfc-link:#5B5BD6;color:var(--pfc-text);font-size:16px;line-height:1.45;text-align:left}',
    '[data-theme="dark"] .pfc,.pfc.pfc-dark{--pfc-card:#1f2937;--pfc-text:#e5e7eb;--pfc-muted:#9ca3af;--pfc-border:#374151;--pfc-soft:#2e2e5a;--pfc-ok:#4ade80;--pfc-ok-soft:#163626;--pfc-warn:#fbbf24;--pfc-warn-soft:#3a2e12;--pfc-bad:#f87171;--pfc-chip:#374151;--pfc-field:#111827;--pfc-link:#a5b4fc}',
    '.pfc *{box-sizing:border-box}',
    '.pfc button{font-family:inherit;cursor:pointer}',
    '.pfc [hidden],.pfc[hidden]{display:none!important}',
    '.pfc-tabs{display:flex;gap:4px;background:var(--pfc-chip);border-radius:12px;padding:4px;margin:4px 0 4px}',
    '.pfc-tabs button{flex:1;border:0;background:none;border-radius:9px;padding:9px 4px;font-weight:700;font-size:.9rem;color:var(--pfc-muted)}',
    '.pfc-tabs button[aria-selected="true"]{background:var(--pfc-card);color:var(--pfc-link);box-shadow:0 1px 4px rgba(0,0,0,.08)}',
    '.pfc-meta{font-size:.85rem;color:var(--pfc-muted);margin:2px 2px 10px}',
    '.pfc-sec{display:flex;align-items:baseline;justify-content:space-between;margin:20px 2px 8px}',
    '.pfc-sec h3{font-size:1rem;font-weight:700;margin:0;color:var(--pfc-text)}',
    '.pfc-sec span{font-size:.85rem;color:var(--pfc-muted)}',
    '.pfc-card,.pfc-row,.pfc-sum>div,.pfc-empty{background:var(--pfc-card);border:1px solid var(--pfc-border);border-radius:12px;box-shadow:0 1px 6px rgba(0,0,0,.04)}',
    '.pfc-sum{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}',
    '.pfc-sum>div{padding:9px 11px}',
    '.pfc-sum b{display:block;font-size:1.3rem;line-height:1.15}',
    '.pfc-sum span{font-size:.78rem;color:var(--pfc-muted)}',
    '.pfc-sum .pfc-sumx{display:block;font-size:.74rem}',
    '.pfc-sum .pfc-late b{color:var(--pfc-bad)} .pfc-sum .pfc-ok b{color:var(--pfc-ok)}',
    '.pfc-list{display:flex;flex-direction:column;gap:8px}',
    '.pfc-row{display:flex;align-items:center;gap:11px;padding:11px}',
    '.pfc-ico{flex:none;width:40px;height:40px;border-radius:10px;display:grid;place-items:center;font-size:1.3rem;background:var(--pfc-soft)}',
    '.pfc-body{flex:1;min-width:0}',
    '.pfc-name{font-weight:700;font-size:.98rem;overflow-wrap:anywhere}',
    '.pfc-slot{font-weight:500;color:var(--pfc-muted)}',
    '.pfc-sub{font-size:.84rem;color:var(--pfc-muted);margin-top:1px}',
    '.pfc-status{font-size:.84rem;margin-top:3px;font-weight:600}',
    '.pfc-row.is-late{border-left:4px solid var(--pfc-bad)} .pfc-row.is-late .pfc-status{color:var(--pfc-bad)}',
    '.pfc-row.is-due .pfc-status{color:var(--pfc-warn)}',
    '.pfc-row.is-later .pfc-status{color:var(--pfc-muted);font-weight:500}',
    '.pfc-row.is-done .pfc-ico{background:var(--pfc-ok-soft)} .pfc-row.is-done .pfc-status{color:var(--pfc-ok)}',
    '.pfc-pill{display:inline-flex;align-items:center;gap:5px;font-size:.76rem;font-weight:600;border-radius:999px;padding:1px 8px 1px 3px;vertical-align:1px;white-space:nowrap}',
    '.pfc-pill.pfc-any{background:var(--pfc-chip);color:var(--pfc-muted);padding-left:8px}',
    '.pfc-dot{width:16px;height:16px;border-radius:50%;display:inline-grid;place-items:center;color:#fff;font-size:.6rem;font-weight:700}',
    '.pfc-done{flex:none;border:0;border-radius:10px;padding:10px 14px;min-width:74px;background:var(--pfc-accent);color:#fff;font-weight:700;font-size:.95rem}',
    '.pfc-done:disabled{opacity:.6}',
    '.pfc-btns{flex:none;display:flex;flex-direction:column;gap:5px}',
    '.pfc-skip{border:1px solid var(--pfc-border);background:var(--pfc-card);color:var(--pfc-muted);border-radius:9px;padding:5px 10px;font-weight:600;font-size:.8rem}',
    '.pfc-skip:disabled{opacity:.6}',
    '.pfc-row.is-skipped .pfc-ico{background:var(--pfc-chip)} .pfc-row.is-skipped .pfc-status{color:var(--pfc-muted)}',
    '.pfc-wk{border-top:1px solid var(--pfc-border);margin-top:8px;padding-top:8px;font-size:.84rem;color:var(--pfc-muted);display:flex;flex-direction:column;gap:3px}',
    '.pfc-wk b{color:var(--pfc-text)} .pfc-wk-miss b,.pfc-miss{color:var(--pfc-bad)}',
    '.pfc-days{overflow:hidden}',
    '.pfc-day{border-bottom:1px solid var(--pfc-border)} .pfc-day:last-child{border-bottom:0}',
    '.pfc-dhead{display:flex;align-items:center;gap:8px;width:100%;background:none;border:0;padding:11px 12px;text-align:left;color:var(--pfc-text);font-size:inherit}',
    '.pfc-dname{font-weight:700;font-size:.93rem;flex:none}',
    '.pfc-dsum{flex:1;text-align:right;font-size:.8rem;color:var(--pfc-muted)}',
    '.pfc-dhead .pfc-chev{color:var(--pfc-muted);width:12px;text-align:center}',
    '.pfc-dlist{padding:0 12px 6px}',
    '.pfc-ai{display:flex;gap:9px;padding:7px 0;border-top:1px solid var(--pfc-border);align-items:flex-start}',
    '.pfc-aico{flex:none;width:26px;height:26px;border-radius:7px;display:grid;place-items:center;font-size:.85rem;background:var(--pfc-soft)}',
    '.pfc-abody{flex:1;min-width:0}',
    '.pfc-aname{font-weight:600;font-size:.88rem;overflow-wrap:anywhere}',
    '.pfc-ast{font-size:.8rem;color:var(--pfc-muted);margin-top:1px}',
    '.pfc-ast .pfc-dot{width:15px;height:15px;margin-right:5px;vertical-align:-3px}',
    '.pfc-ai.is-done .pfc-ast{color:var(--pfc-ok)} .pfc-ai.is-missed .pfc-ast,.pfc-ai.is-late .pfc-ast{color:var(--pfc-bad);font-weight:600} .pfc-ai.is-due .pfc-ast{color:var(--pfc-warn);font-weight:600}',
    '.pfc-ai.is-skipped .pfc-aico{background:var(--pfc-chip)}',
    '.pfc-anone{color:var(--pfc-muted);font-size:.86rem}',
    '.pfc-reasons{display:flex;flex-direction:column;gap:6px;margin-top:10px}',
    '.pfc-reasons button{text-align:left;border:1.5px solid var(--pfc-border);background:var(--pfc-card);border-radius:10px;padding:10px 12px;font-weight:600;font-size:.93rem;color:var(--pfc-text)}',
    '.pfc-reasons button[aria-checked="true"]{border-color:var(--pfc-accent);background:var(--pfc-soft);color:var(--pfc-link)}',
    '.pfc-count{text-align:right;font-size:.78rem;color:var(--pfc-muted);margin-top:3px}',
    '.pfc-btn:disabled{opacity:.5}',
    '.pfc-undo{flex:none;border:1px solid var(--pfc-border);background:var(--pfc-card);color:var(--pfc-muted);border-radius:10px;padding:8px 12px;font-weight:600;font-size:.86rem}',
    '.pfc-empty{padding:16px;text-align:center;color:var(--pfc-muted);font-size:.92rem}',
    '.pfc-flat{border:0;box-shadow:none}',
    '.pfc-more{width:100%;background:none;border:0;color:var(--pfc-link);font-weight:700;padding:10px;font-size:.9rem}',
    '.pfc-tally{padding:10px 12px}',
    '.pfc-trow{display:flex;align-items:center;gap:10px;margin:6px 0}',
    '.pfc-tn{width:68px;font-weight:600;font-size:.9rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.pfc-bar{flex:1;height:9px;background:var(--pfc-chip);border-radius:999px;overflow:hidden}',
    '.pfc-bar i{display:block;height:100%;border-radius:999px;min-width:2px}',
    '.pfc-tc{width:26px;text-align:right;font-weight:700;font-size:.9rem}',
    '.pfc-item{display:flex;gap:10px;padding:10px 12px;border-bottom:1px solid var(--pfc-border);align-items:flex-start;font-size:.93rem}',
    '.pfc-item:last-child{border-bottom:0}',
    '.pfc-when{margin-left:auto;font-size:.8rem;color:var(--pfc-muted);white-space:nowrap;padding-left:8px}',
    '.pfc-fday{font-size:.75rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--pfc-muted);padding:11px 12px 3px}',
    '.pfc-av{flex:none;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:700;font-size:.85rem}',
    '.pfc-mrow{display:flex;align-items:flex-start;gap:12px;padding:12px;border-bottom:1px solid var(--pfc-border);cursor:pointer}',
    '.pfc-mrow:last-child{border-bottom:0}',
    '.pfc-mrow .pfc-chev{color:var(--pfc-muted);font-size:1.2rem;align-self:center}',
    '.pfc-mem{padding:12px;border-bottom:1px solid var(--pfc-border)}',
    '.pfc-mem:last-child{border-bottom:0}',
    '.pfc-mtop{display:flex;align-items:center;gap:12px}',
    '.pfc-minfo{flex:1;min-width:0}',
    '.pfc-mname{font-weight:700;display:block;background:none;border:0;padding:0;color:var(--pfc-text);font-size:1rem;text-align:left}',
    '.pfc-mst{font-size:.82rem;color:var(--pfc-muted)} .pfc-mst.on{color:var(--pfc-ok)} .pfc-mst.off{color:var(--pfc-bad)}',
    '.pfc-acts{display:flex;flex-wrap:wrap;gap:6px;padding-left:42px;margin-top:8px}',
    '.pfc-acts button,.pfc-btn2{border:1px solid var(--pfc-border);background:var(--pfc-card);border-radius:9px;padding:7px 11px;font-weight:600;font-size:.86rem;color:var(--pfc-text)}',
    '.pfc-acts .pfc-primary,.pfc-btn{background:var(--pfc-accent);border:1px solid var(--pfc-accent);color:#fff;border-radius:10px;font-weight:700}',
    '.pfc-btn{padding:11px 16px;font-size:.95rem}',
    '.pfc-acts .pfc-confirm{border-color:var(--pfc-bad);color:var(--pfc-bad)}',
    '.pfc-wide{width:100%;margin-top:12px}',
    '.pfc-help{font-size:.84rem;color:var(--pfc-muted);margin:8px 2px 0}',
    '.pfc-note{font-size:.85rem;color:var(--pfc-warn);background:var(--pfc-warn-soft);border-radius:10px;padding:10px 12px;margin-top:12px}',
    '.pfc-addrow{display:flex;gap:8px;margin-top:10px}',
    '.pfc input,.pfc select{width:100%;border:1.5px solid var(--pfc-border);border-radius:9px;padding:10px 12px;font:inherit;font-size:16px;color:var(--pfc-text);background:var(--pfc-field);outline:none;margin:0}',
    '.pfc input:focus,.pfc select:focus{border-color:var(--pfc-accent)}',
    '.pfc-addrow input{flex:1}',
    '.pfc-sheetbg{position:fixed;inset:0;background:rgba(30,39,50,.45);z-index:10050;display:flex;align-items:flex-end;justify-content:center}',
    '.pfc-sheet{background:var(--pfc-card);width:100%;max-width:560px;border-radius:18px 18px 0 0;max-height:92vh;overflow:auto;padding:18px 16px calc(18px + env(safe-area-inset-bottom))}',
    '.pfc-sheet h3{font-size:1.1rem;font-weight:700;margin:0 0 6px;color:var(--pfc-text)}',
    '.pfc-sheet label.pfc-f{display:block;font-weight:600;font-size:.9rem;margin:12px 0 5px}',
    '.pfc-seg{display:flex;gap:6px;flex-wrap:wrap}',
    '.pfc-seg button{border:1.5px solid var(--pfc-border);background:var(--pfc-card);border-radius:999px;padding:7px 12px;font-weight:600;font-size:.88rem;color:var(--pfc-muted)}',
    '.pfc-seg button[aria-pressed="true"]{border-color:var(--pfc-accent);background:var(--pfc-soft);color:var(--pfc-link)}',
    '.pfc-icons{display:flex;gap:6px;flex-wrap:wrap}',
    '.pfc-icons button{width:42px;height:42px;border-radius:10px;border:1.5px solid var(--pfc-border);background:var(--pfc-card);font-size:1.2rem;padding:0}',
    '.pfc-icons button[aria-pressed="true"]{border-color:var(--pfc-accent);background:var(--pfc-soft)}',
    '.pfc-colors button{width:34px;height:34px;border-radius:50%;border:3px solid transparent;padding:0}',
    '.pfc-colors button[aria-pressed="true"]{border-color:var(--pfc-text)}',
    '.pfc-times{display:flex;flex-direction:column;gap:6px}',
    '.pfc-t{display:flex;gap:6px;align-items:center}',
    '.pfc-t input[type=text]{flex:1.3} .pfc-t input[type=time]{flex:1}',
    '.pfc-x{border:0;background:none;color:var(--pfc-muted);font-size:1.1rem;padding:6px}',
    '.pfc-link{border:0;background:none;color:var(--pfc-link);font-weight:700;padding:6px 0;text-align:left;font-size:.92rem}',
    '.pfc-sheet .pfc-actions{display:flex;gap:8px;margin-top:18px;flex-wrap:wrap}',
    '.pfc-sheet .pfc-actions .pfc-btn{flex:1}',
    '.pfc-danger{border:1px solid #f5c2c2;border-radius:10px;padding:11px 14px;background:var(--pfc-card);color:var(--pfc-bad);font-weight:600}',
    '.pfc-url{font-family:ui-monospace,Menlo,monospace;font-size:.78rem;background:var(--pfc-chip);border-radius:8px;padding:8px 10px;word-break:break-all;margin:10px 0 0;color:var(--pfc-muted)}',
    '.pfc-err{color:var(--pfc-bad);font-size:.86rem;margin-top:8px}',
    '.pfc-toast{position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));transform:translateX(-50%);background:#1e2732;color:#fff;border-radius:10px;padding:10px 14px;font-size:.92rem;z-index:10060;display:flex;gap:12px;align-items:center;max-width:92vw;box-shadow:0 4px 18px rgba(0,0,0,.2)}',
    '.pfc-toast button{background:none;border:0;color:#c4b5fd;font-weight:700;padding:0;font-size:.92rem}',
    '.pfc-bnav{position:fixed;left:0;right:0;bottom:0;background:var(--pfc-card);border-top:1px solid var(--pfc-border);display:flex;justify-content:center;z-index:20;padding-bottom:env(safe-area-inset-bottom)}',
    '.pfc-bnav div{display:flex;max-width:640px;width:100%}',
    '.pfc-bnav button{flex:1;background:none;border:0;padding:9px 4px 11px;color:var(--pfc-muted);font-size:.78rem;font-weight:600;display:flex;flex-direction:column;align-items:center;gap:3px}',
    '.pfc-bnav svg{width:22px;height:22px}',
    '.pfc-bnav button[aria-selected="true"]{color:var(--pfc-link)}'
  ].join('\n');
  C.injectCss = function(){
    if(document.getElementById('pfc-css')) return;
    var s = document.createElement('style'); s.id = 'pfc-css'; s.textContent = CSS; document.head.appendChild(s);
  };

  /* ---- bottom sheets (shared by owner and family link) ---- */
  var sheetEl = null;
  function closeSheet(){ if(sheetEl){ sheetEl.remove(); sheetEl = null; document.documentElement.style.overflow = ''; } }
  function openSheet(html){
    closeSheet();
    var bg = sheetEl = document.createElement('div'); bg.className = 'pfc pfc-sheetbg';
    bg.innerHTML = '<div class="pfc-sheet" role="dialog" aria-modal="true">' + html + '</div>';
    bg.addEventListener('click', function(e){ if(e.target === bg) closeSheet(); });
    document.body.appendChild(bg); document.documentElement.style.overflow = 'hidden';
    return bg;
  }
  // Skip sheet: pick a reason (Other needs a short note). done(reason, note|null).
  function skipSheet(title, done){
    var pick = null;
    var s = openSheet('<h3>Skip ' + esc(title) + '?</h3><p class="pfc-help" style="margin:0">Pick a reason. Everyone will see it in Today and Activity.</p>' +
      '<div class="pfc-reasons" role="radiogroup" aria-label="Reason">' + REASONS.map(function(r){ return '<button type="button" role="radio" aria-checked="false" data-r="' + r.code + '">' + esc(r.label) + '</button>'; }).join('') + '</div>' +
      '<div data-other hidden><label class="pfc-f" for="pfc-snote">What happened?</label><input type="text" id="pfc-snote" maxlength="' + NOTE_MAX + '" placeholder="A few words" autocomplete="off"><div class="pfc-count"><span data-n>0</span>/' + NOTE_MAX + '</div></div>' +
      '<div class="pfc-err" data-err hidden></div>' +
      '<div class="pfc-actions"><button type="button" class="pfc-btn2" data-x>Cancel</button><button type="button" class="pfc-btn" data-ok disabled>Skip</button></div>');
    var q = function(sel){ return s.querySelector(sel); }, note = q('#pfc-snote');
    function valid(){ return pick && (pick !== 'other' || note.value.trim().length > 0); }
    function upd(){ q('[data-n]').textContent = note.value.length; q('[data-ok]').disabled = !valid(); if(valid()) q('[data-err]').hidden = true; }
    q('.pfc-reasons').onclick = function(e){
      var b = e.target.closest('[data-r]'); if(!b) return; pick = b.getAttribute('data-r');
      Array.prototype.forEach.call(s.querySelectorAll('[data-r]'), function(x){ x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
      q('[data-other]').hidden = pick !== 'other'; if(pick === 'other') note.focus();
      upd();
    };
    note.oninput = upd;
    q('[data-x]').onclick = closeSheet;
    q('[data-ok]').onclick = function(){
      var n = note.value.trim().slice(0, NOTE_MAX);
      if(!valid()){ var er = q('[data-err]'); er.hidden = false; er.textContent = pick ? 'Add a few words about why.' : 'Pick a reason.'; return; }
      closeSheet(); done(pick, pick === 'other' ? n : null);
    };
    return s;
  }
  C.skipSheet = skipSheet;
  function slotTitle(c, slot){ var s = c && c.freq === 'daily' && c.slots && c.slots[slot]; return (c ? c.name : 'this chore') + (s && s.label ? ' · ' + s.label : ''); }

  var toastTimer = null;
  function toast(msg, undoFn){
    var t = document.getElementById('pfc-toast');
    if(!t){ t = document.createElement('div'); t.id = 'pfc-toast'; t.className = 'pfc pfc-toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
    t.innerHTML = '<span></span>' + (undoFn ? '<button type="button">Undo</button>' : '');
    t.firstChild.textContent = msg; t.hidden = false;
    if(undoFn) t.lastChild.onclick = function(){ t.hidden = true; undoFn(); };
    clearTimeout(toastTimer); toastTimer = setTimeout(function(){ t.hidden = true; }, 4000);
  }
  C.toast = toast;

  /* =====================================================================
     Family link page (check-off only)
     api: { load() -> Promise<server state>, done(choreId, slot) -> Promise<{result,state}>,
            skip(choreId, slot, reason, note) -> Promise<{result,state}>,
            undo(doneId) -> Promise<{result,state}> }  — errors: {code:'link_off'|'link_inactive'|...}
     ===================================================================== */
  function vmFromServer(st){
    var people = (st.people || []).map(function(p){ return { key: p.key, label: p.label, color: p.color || COLORS[0], owner: !!p.owner }; });
    var tz = st.timezone || 'UTC';
    return {
      tz: tz, today: st.today || dayIn(tz), nowMin: partsIn(tz, Date.now()).min, me: st.me && st.me.key,
      owner: st.owner, pets: st.pets || [], people: people,
      chores: (st.chores || []).map(function(c){ return { id: c.id, name: c.name, icon: c.icon, pet: c.pet, freq: c.freq, slots: c.slots || [], everyN: c.every_n, weekday: c.weekday, start: c.start_on, who: c.who, from: c.track_from || null }; }),
      done: (st.done || []).map(function(d){ return { id: d.id, chore: d.chore_id, slot: d.slot, day: d.day, by: d.by, label: d.label, at: new Date(d.at).getTime(), mine: !!d.mine, canUndo: !!d.can_undo, status: d.status === 'skipped' ? 'skipped' : 'done', reason: d.reason || null, note: d.note || null }; })
    };
  }
  C.vmFromServer = vmFromServer;

  C.mountMember = function(root, api, hooks){
    C.injectCss();
    hooks = hooks || {};
    var st = null, view = 'today', opt = { busy: {} }, timer = null;
    root.classList.add('pfc');
    var nav = document.createElement('nav'); nav.className = 'pfc pfc-bnav'; nav.setAttribute('role', 'tablist');
    nav.innerHTML = '<div><button role="tab" data-v="today" aria-selected="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/></svg>Today</button>' +
      '<button role="tab" data-v="activity" aria-selected="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>Activity</button></div>';
    nav.hidden = true;
    Array.prototype.forEach.call(document.querySelectorAll('.pfc-bnav'), function(n){ n.remove(); });
    (hooks.navParent || document.body).appendChild(nav);
    nav.addEventListener('click', function(e){ var b = e.target.closest('[data-v]'); if(!b) return; view = b.getAttribute('data-v'); render(); window.scrollTo(0, 0); });

    function render(){
      if(!st) return;
      var vm = vmFromServer(st);
      if(hooks.onState) hooks.onState(st, vm);
      nav.hidden = false;
      Array.prototype.forEach.call(nav.querySelectorAll('[data-v]'), function(b){ b.setAttribute('aria-selected', b.getAttribute('data-v') === view ? 'true' : 'false'); });
      root.innerHTML = view === 'today' ? renderToday(vm, opt) : renderActivity(vm, opt);
    }
    function fail(err){
      var code = err && err.code;
      if(code === 'link_off' || code === 'link_inactive'){ stop(); nav.hidden = true; if(hooks.onOff) hooks.onOff(code, err.owner || (st && st.owner)); return; }
      if(hooks.onError) hooks.onError(err);
      else toast('Could not reach Pawfolio. Check your connection.');
    }
    function load(){ return api.load().then(function(s){ st = s; render(); }, fail); }
    function stop(){ clearInterval(timer); timer = null; }
    root.addEventListener('click', function(e){
      var d = e.target.closest('[data-pfc-done]');
      if(d){
        var key = d.getAttribute('data-pfc-done'); if(opt.busy[key]) return;
        var p = key.split('|'); opt.busy[key] = true; render();
        api.done(p[0], +p[1]).then(function(r){
          delete opt.busy[key]; st = r.state; render();
          var res = r.result || {};
          if(res.outcome === 'done'){ var c = st.chores.filter(function(x){ return x.id === p[0]; })[0]; toast((c ? c.name : 'Chore') + ' marked done', function(){ undo(res.done_id); }); }
          else outcomeToast(res);
        }, function(err){ delete opt.busy[key]; render(); fail(err); });
        return;
      }
      var sk = e.target.closest('[data-pfc-skip]');
      if(sk){
        var skey = sk.getAttribute('data-pfc-skip'); if(opt.busy[skey]) return;
        var sp = skey.split('|'), ch = st.chores.filter(function(x){ return x.id === sp[0]; })[0];
        skipSheet(slotTitle(ch, +sp[1]), function(reason, note){
          opt.busy[skey] = true; render();
          api.skip(sp[0], +sp[1], reason, note).then(function(r){
            delete opt.busy[skey]; st = r.state; render();
            var res = r.result || {};
            if(res.outcome === 'done') toast((ch ? ch.name : 'Chore') + ' skipped · ' + reasonText({ reason: reason, note: note }), function(){ undo(res.done_id); });
            else outcomeToast(res);
          }, function(err){ delete opt.busy[skey]; render(); if(err && err.code === 'bad_reason') toast('Pick a reason to skip.'); else fail(err); });
        });
        return;
      }
      var u = e.target.closest('[data-pfc-undo]'); if(u){ undo(u.getAttribute('data-pfc-undo')); return; }
      var tg = e.target.closest('[data-pfc-toggle]'); if(tg){ var k = tg.getAttribute('data-pfc-toggle'); opt[k] = !opt[k]; render(); }
    });
    function outcomeToast(res){
      if(res.outcome === 'already') toast(alreadyMsg({ status: res.status, reason: res.reason, note: res.note, label: res.label, at: res.at ? new Date(res.at).getTime() : null }, st.timezone));
      else if(res.outcome === 'not_due') toast('That chore isn\u2019t due today.');
    }
    function undo(id){
      if(!id) return;
      api.undo(id).then(function(r){
        st = r.state; render();
        if(r.result && r.result.outcome === 'too_late') toast('Too late to undo — it\u2019s been over 5 minutes.');
      }, fail);
    }
    load();
    timer = setInterval(function(){ if(!document.hidden) load(); }, 30000);
    document.addEventListener('visibilitychange', function(){ if(!document.hidden && timer) load(); });
    return { reload: load, stop: function(){ stop(); nav.remove(); } };
  };

  /* Demo only: a family link page backed by the owner's own data instead of the
     server, with the same rules (check-off only, one tap per check-off, undo your
     own within 5 minutes, turned-off link). ctx = { S, pets, tz, refresh }. */
  C.simulateMember = function(ctx, personId){
    var S = ctx.S, UNDO_MS = 5 * 60000;
    function person(){ return S.people.filter(function(p){ return p.id === personId; })[0]; }
    function check(){
      var p = person(), o = ownerOf(S);
      if(!p) return { code: 'link_inactive' };
      if(!p.link || p.link.status !== 'on') return { code: p.link && p.link.status === 'off' ? 'link_off' : 'link_inactive', owner: o.name };
      return null;
    }
    function state(){
      var vm = ownerVm(S, ctx.pets, ctx.tz), p = person(), now = Date.now();
      p.lastSeen = new Date(now).toISOString();
      return {
        owner: vm.owner, pets: vm.pets, timezone: vm.tz, today: vm.today, me: { key: p.id, label: p.name },
        people: vm.people.map(function(x){ return { key: x.key, label: x.label, color: x.color, owner: x.owner }; }),
        chores: vm.chores.map(function(c){ return { id: c.id, name: c.name, icon: c.icon, pet: c.pet, freq: c.freq, slots: c.slots, every_n: c.everyN, weekday: c.weekday, start_on: c.start, who: c.who, track_from: c.from || null }; }),
        done: S.log.map(function(e){ var mine = e.by === personId; return { id: e.id, chore_id: e.choreId, slot: e.slot, day: e.day, by: e.by, label: e.name, at: new Date(e.at).toISOString(), mine: mine, can_undo: mine && now - e.at < UNDO_MS, status: e.status || 'done', reason: e.reason || null, note: e.note || null }; })
      };
    }
    function wrap(fn){ return new Promise(function(res, rej){ setTimeout(function(){ var bad = check(); if(bad) return rej(bad); var r = fn(); ctx.refresh(); res(r); }, 120); }); }
    function mark(id, slot, status, reason, note){
      return wrap(function(){
        var c = S.chores.filter(function(x){ return x.id === id; })[0], today = dayIn(ctx.tz), p = person();
        if(!c || !isDue(c, today) || (c.freq === 'daily' && !c.slots[slot]) || (c.freq !== 'daily' && slot !== 0)) return { result: { outcome: 'not_due' }, state: state() };
        var e = S.log.filter(function(x){ return x.choreId === id && x.slot === slot && x.day === today; })[0];
        if(e) return { result: { outcome: 'already', label: e.name, at: new Date(e.at).toISOString(), status: e.status || 'done', reason: e.reason || null, note: e.note || null }, state: state() };
        var n = { id: 'd' + uid(), choreId: id, slot: slot, day: today, by: p.id, name: p.name, at: Date.now() };
        if(status === 'skipped'){ n.status = 'skipped'; n.reason = reason; if(note) n.note = note; }
        S.log.push(n);
        return { result: { outcome: 'done', done_id: n.id, status: status }, state: state() };
      });
    }
    return {
      load: function(){ return wrap(state); },
      done: function(id, slot){ return mark(id, slot, 'done'); },
      skip: function(id, slot, reason, note){
        if(!reasonOf(reason) || (reason === 'other' && !(note || '').trim()) || (note || '').length > NOTE_MAX) return Promise.reject({ code: 'bad_reason' });
        return mark(id, slot, 'skipped', reason, reason === 'other' ? note.trim() : null);
      },
      undo: function(doneId){
        return wrap(function(){
          var e = S.log.filter(function(x){ return x.id === doneId; })[0];
          if(!e || e.by !== personId) return { result: { outcome: 'not_yours' }, state: state() };
          if(Date.now() - e.at >= UNDO_MS) return { result: { outcome: 'too_late' }, state: state() };
          S.log = S.log.filter(function(x){ return x !== e; });
          return { result: { outcome: 'undone' }, state: state() };
        });
      }
    };
  };

  /* =====================================================================
     Owner side
     S = { v:1, people:[{id,name,color,owner,link:{status:'none'|'on'|'off',hash,synced},lastSeen}],
           chores:[{id,name,icon,petId:'all'|id,petName,freq,slots,everyN,weekday,start,who:'any'|id,trackFrom}],
           log:[{id,srv,choreId,slot,day,by,name,at,pending,status?:'skipped',reason?,note?}] (last 7 days),
           undo:[srv ids], shared, rev, syncedRev, lastSync }
     trackFrom: the day a chore was added or its schedule last changed, so
     Activity never calls earlier days "Missed".
     ===================================================================== */
  function fresh(ownerName){
    return { v: 1, people: [{ id: 'p' + uid(), name: ownerName || 'Me', color: COLORS[0], owner: true, link: { status: 'none' } }], chores: [], log: [], undo: [], shared: false, rev: 1, syncedRev: 0, lastSync: null };
  }
  function normalize(S, ownerName){
    if(!S || typeof S !== 'object' || !Array.isArray(S.people)) return fresh(ownerName);
    S.chores = Array.isArray(S.chores) ? S.chores : [];
    S.log = Array.isArray(S.log) ? S.log : [];
    S.undo = Array.isArray(S.undo) ? S.undo : [];
    S.people.forEach(function(p){ if(!p.link) p.link = { status: 'none' }; });
    if(!S.people.some(function(p){ return p.owner; })) S.people.unshift(fresh(ownerName).people[0]);
    if(!S.rev) S.rev = 1;
    var today = dayIn(localTz());
    S.log = S.log.filter(function(e){ return e && e.day >= addDays(today, -(HISTORY_DAYS - 1)); });
    // Chores from v3.62.0 have no trackFrom: use their earliest check-off, else today.
    S.chores.forEach(function(c){
      if(c.trackFrom) return;
      var f = today; S.log.forEach(function(e){ if(e.choreId === c.id && e.day < f) f = e.day; });
      c.trackFrom = f;
    });
    return S;
  }
  C.normalizeOwner = normalize;
  function ownerOf(S){ return S.people.filter(function(p){ return p.owner; })[0]; }
  function petLabel(c, pets){
    if(c.petId === 'all' || !c.petId) return null;
    for(var i = 0; i < pets.length; i++) if(String(pets[i].id) === String(c.petId)) return pets[i].name;
    return c.petName || null;
  }
  function ownerVm(S, pets, tz){
    var o = ownerOf(S), now = Date.now(), today = dayIn(tz, now);
    return {
      tz: tz, today: today, nowMin: partsIn(tz, now).min, me: o.id, owner: o.name,
      pets: pets.map(function(p){ return p.name; }),
      people: S.people.map(function(p){ return { key: p.id, label: p.name, color: p.color, owner: !!p.owner }; }),
      chores: S.chores.map(function(c){ return { id: c.id, name: c.name, icon: c.icon, pet: petLabel(c, pets), freq: c.freq, slots: c.slots || [], everyN: c.everyN, weekday: c.weekday, start: c.start, who: c.who === 'any' ? null : c.who, from: c.trackFrom || null }; }),
      done: S.log.map(function(e){ var mine = e.by === o.id; return { id: e.id, chore: e.choreId, slot: e.slot, day: e.day, by: e.by, label: e.name, at: e.at, mine: mine, canUndo: mine && e.day === today, status: e.status === 'skipped' ? 'skipped' : 'done', reason: e.reason || null, note: e.note || null }; })
    };
  }
  C.ownerVm = ownerVm;

  // What the server needs (owner RPC pawfolio_chores_sync).
  function syncPayload(S, pets, tz){
    var o = ownerOf(S);
    return {
      p_owner_label: o.name, p_timezone: tz, p_pets: pets.map(function(p){ return p.name; }),
      p_people: S.people.map(function(p){
        var l = p.link || {}, link = 'keep';
        if(!p.owner){ if(l.status === 'off') link = 'off'; else if(l.status === 'on' && !l.synced && l.hash) link = l.hash; }
        return { id: p.id, name: p.name, color: p.color, owner: !!p.owner, link: link };
      }),
      p_chores: S.chores.map(function(c){
        return { id: c.id, name: c.name, icon: c.icon, pet: petLabel(c, pets), freq: c.freq,
          slots: c.freq === 'daily' ? c.slots : [], everyN: c.everyN, weekday: c.weekday, start: c.start, who: c.who, trackFrom: c.trackFrom || null };
      })
    };
  }
  C.syncPayload = syncPayload;

  function setStatus(e, d){
    if(d.status === 'skipped'){ e.status = 'skipped'; e.reason = d.reason || null; if(d.note) e.note = d.note; else delete e.note; }
    else { delete e.status; delete e.reason; delete e.note; }
  }
  // Merge server check-offs (last HISTORY_DAYS) into the phone's log.
  function applyPull(S, pull, since){
    var srv = {}; (pull.done || []).forEach(function(d){ srv[d.id] = d; });
    var have = {};
    S.log = S.log.filter(function(e){
      if(!e.srv) return true;
      if(e.day < since) return true;
      var d = srv[e.srv]; if(!d) return false;     // undone on a link, or chore deleted
      e.by = d.by; e.name = d.label; e.at = new Date(d.at).getTime(); setStatus(e, d); have[e.srv] = true; return true;
    });
    (pull.done || []).forEach(function(d){
      if(have[d.id]) return;
      // a not-yet-uploaded tap for the same check-off loses to the server's copy
      S.log = S.log.filter(function(e){ return !(e.choreId === d.chore && e.slot === d.slot && e.day === d.day && !e.srv); });
      var n = { id: 's' + d.id.slice(0, 12), srv: d.id, choreId: d.chore, slot: d.slot, day: d.day, by: d.by, name: d.label, at: new Date(d.at).getTime() };
      setStatus(n, d); S.log.push(n);
    });
    (pull.people || []).forEach(function(x){ S.people.forEach(function(p){ if(p.id === x.id) p.lastSeen = x.last_seen_at || null; }); });
  }
  C.applyPull = applyPull;

  // rpc(fn, args) -> Promise<data> (throws on error). Order: definitions, queued
  // undos, pending taps, then pull. Returns S (mutated).
  C.syncOwner = function(S, pets, tz, rpc){
    var today = dayIn(tz), since = addDays(today, -(HISTORY_DAYS - 1)), rev = S.rev;
    var p = Promise.resolve(), v1 = false;
    // Migration 0015 adds the *_v2 / mark functions; until it's applied fall back to 0014's.
    function missing(err){ return err && (err.code === 'PGRST202' || err.code === '42883' || /could not find the function|does not exist/i.test(err.message || '')); }
    if(S.syncedRev !== rev){
      p = p.then(function(){ return rpc('pawfolio_chores_sync', syncPayload(S, pets, tz)); }).then(function(){
        S.people.forEach(function(x){ if(x.link && x.link.status === 'on') x.link.synced = true; });
        if(S.rev === rev) S.syncedRev = rev;
      });
    }
    p = p.then(function(){
      var q = S.undo.slice();
      return q.reduce(function(acc, id){
        return acc.then(function(){ return rpc('pawfolio_chore_undo_owner', { p_done: id }); }).then(function(){ S.undo = S.undo.filter(function(x){ return x !== id; }); });
      }, Promise.resolve());
    });
    p = p.then(function(){
      var pend = S.log.filter(function(e){ return e.pending && !e.srv; });
      return pend.reduce(function(acc, e){
        return acc.then(function(){
          if(e.day < since){ e.pending = false; return; }
          var at = new Date(e.at).toISOString(), skip = e.status === 'skipped';
          var old = function(){ v1 = true; if(skip) return null; return rpc('pawfolio_chore_done_owner', { p_chore: e.choreId, p_slot: e.slot, p_day: e.day, p_done_at: at }); };
          return (v1 ? Promise.resolve(old()) : rpc('pawfolio_chore_mark_owner', { p_chore: e.choreId, p_slot: e.slot, p_day: e.day, p_at: at,
            p_status: skip ? 'skipped' : 'done', p_reason: skip ? e.reason : null, p_note: skip ? (e.note || null) : null }).then(null, function(err){ if(missing(err)) return old(); throw err; })).then(function(r){
            if(r === null) return;          // a skip waits until the server has migration 0015
            e.pending = false;
            if(r && r.done){ e.srv = r.done.id; e.by = r.done.by; e.name = r.done.label; e.at = new Date(r.done.at).getTime(); setStatus(e, r.done); e.already = r.outcome === 'already'; }
          });
        });
      }, Promise.resolve());
    });
    p = p.then(function(){
      if(v1) return rpc('pawfolio_chores_pull', { p_since: since });
      return rpc('pawfolio_chores_pull_v2', { p_since: since }).then(null, function(err){ if(missing(err)) return rpc('pawfolio_chores_pull', { p_since: since }); throw err; });
    }).then(function(pull){
      if(pull) applyPull(S, pull, since);
      S.log = S.log.filter(function(e){ return e.day >= since; });
      S.lastSync = Date.now();
      return S;
    });
    return p;
  };

  /* host: {
       load() -> S|null, save(S), pets() -> [{id,name}], ownerName() -> string,
       tokenGet(personId), tokenSet(personId, token|null), linkFor(token) -> url,
       sync(S) -> Promise<S> | null   (null when sharing isn't available),
       share(url, person) -> Promise, toast(msg, undoFn)?, tz()?,
       familyNote?: html, preview?(person, ctx) (demo only; ctx for C.simulateMember), canShare() -> bool }
  */
  C.mountOwner = function(root, host){
    C.injectCss();
    var tz = host.tz ? host.tz() : localTz();
    var S = normalize(host.load(), host.ownerName());
    var view = 'today', opt = {}, syncing = null, syncErr = false, confirmKey = null;
    var say = host.toast || toast;
    root.classList.add('pfc');

    function save(defs){ if(defs) S.rev = (S.rev || 0) + 1; host.save(S); }
    function pets(){ try { return host.pets() || []; } catch(e){ return []; } }
    function personById(id){ return S.people.filter(function(p){ return p.id === id; })[0]; }
    function sync(){
      if(!S.shared || !host.sync) return Promise.resolve();
      if(syncing) return syncing.then(function(){ return S.syncedRev !== S.rev || S.log.some(function(e){ return e.pending; }) ? sync() : null; });
      syncing = Promise.resolve().then(function(){ return host.sync(S); }).then(function(){
        syncErr = false;
        S.log.forEach(function(e){ if(e.already){ delete e.already; say(alreadyMsg(e, tz)); } });
        host.save(S);
      }, function(){ syncErr = true; }).then(function(){ syncing = null; render(); });
      return syncing;
    }
    var syncT = null;
    function syncSoon(){ clearTimeout(syncT); syncT = setTimeout(sync, 400); }

    function tabs(){
      return '<div class="pfc-tabs" role="tablist">' + [['today', 'Today'], ['activity', 'Activity'], ['chores', 'Chores'], ['family', 'Family']].map(function(t){
        return '<button type="button" role="tab" data-pfc-view="' + t[0] + '" aria-selected="' + (view === t[0]) + '">' + t[1] + '</button>';
      }).join('') + '</div>';
    }
    function metaLine(vm){
      var bits = [dateLong(vm.today)];
      if(vm.pets.length) bits.push(andList(vm.pets));
      var s = '<div class="pfc-meta">' + esc(bits.join(' · ')) + '</div>';
      if(S.shared && host.sync){
        s += '<div class="pfc-meta" data-pfc-syncline>' + (syncErr ? 'Can\u2019t reach family links right now — changes are saved on this phone and will send when you\u2019re back online.' :
          S.lastSync ? 'Family links updated ' + fmtClock(S.lastSync, tz) + ' · refreshes every minute' : 'Connecting family links…') + '</div>';
      }
      return s;
    }
    function starterHtml(){
      return 'No chores yet.<div style="margin-top:10px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><button type="button" class="pfc-btn" data-pfc-add>+ Add a chore</button>' +
        (pets().length ? '<button type="button" class="pfc-btn2" data-pfc-starter>Start with feeding & water</button>' : '') + '</div>';
    }
    function renderChores(vm){
      var h = '<div class="pfc-sec"><h3>Household chores</h3><span>' + S.chores.length + (S.chores.length === 1 ? ' chore' : ' chores') + '</span></div>';
      h += S.chores.length ? '<div class="pfc-card">' + vm.chores.map(function(c){
        return '<div class="pfc-mrow" data-pfc-edit="' + esc(c.id) + '" role="button" tabindex="0"><div class="pfc-ico">' + esc(c.icon) + '</div><div class="pfc-body"><div class="pfc-name">' + esc(c.name) + '</div><div class="pfc-sub">' + esc(c.pet || 'All pets') + ' · ' + esc(freqText(c)) + '</div><div class="pfc-status" style="font-weight:500">' + chip(vm, c.who) + '</div></div><span class="pfc-chev">›</span></div>';
      }).join('') + '</div>' : '<div class="pfc-empty">' + starterHtml() + '</div>';
      if(S.chores.length) h += '<button type="button" class="pfc-btn pfc-wide" data-pfc-add>+ Add a chore</button>';
      h += '<p class="pfc-help">Only you can add or change chores. Family links can check chores off.</p>';
      return h;
    }
    function linkStatus(p){
      var l = p.link || {};
      if(l.status === 'off') return '<span class="pfc-mst off">Link is turned off</span>';
      if(l.status !== 'on') return '<span class="pfc-mst">No link yet</span>';
      if(!host.tokenGet(p.id)) return '<span class="pfc-mst on">Link is on</span><span class="pfc-mst"> · made on another phone</span>';
      if(!l.synced) return '<span class="pfc-mst">Link is on · waiting to connect</span>';
      return '<span class="pfc-mst on">Link is on</span><span class="pfc-mst"> · ' + (p.lastSeen ? 'opened ' + esc(ago(p.lastSeen)) : 'not opened yet') + '</span>';
    }
    function btn(kind, p, label, cls){
      var key = kind + ':' + p.id, armed = confirmKey === key;
      return '<button type="button" class="' + (cls || '') + (armed ? ' pfc-confirm' : '') + '" data-pfc-act="' + kind + '" data-id="' + esc(p.id) + '">' + (armed ? 'Tap again to ' + label.toLowerCase() : label) + '</button>';
    }
    function renderFamily(){
      var canShare = host.canShare ? host.canShare() : true;
      var h = '<div class="pfc-sec"><h3>Family links</h3></div><div class="pfc-card">' + S.people.map(function(p){
        var av = '<span class="pfc-av" style="background:' + p.color + '">' + esc(p.name.charAt(0)) + '</span>';
        var top = '<div class="pfc-mtop">' + av + '<div class="pfc-minfo"><button type="button" class="pfc-mname" data-pfc-person="' + esc(p.id) + '">' + esc(p.name) + ' <span style="font-weight:500;font-size:.8rem;color:var(--pfc-muted)">Edit</span></button>';
        if(p.owner) return '<div class="pfc-mem">' + top + '<span class="pfc-mst">You · Pawfolio · manages chores</span></div></div></div>';
        var l = p.link || {}, acts = '';
        if(l.status === 'on' && host.tokenGet(p.id)) acts = btn('share', p, 'Share link', 'pfc-primary') + btn('off', p, 'Turn off');
        else if(l.status === 'on') acts = btn('new', p, 'New link', 'pfc-primary') + btn('off', p, 'Turn off');
        else acts = btn('new', p, l.status === 'off' ? 'New link' : 'Make link', 'pfc-primary');
        if(host.preview && l.status !== 'none') acts += btn('preview', p, 'See their page');
        acts += btn('remove', p, 'Remove');
        return '<div class="pfc-mem">' + top + linkStatus(p) + '</div></div><div class="pfc-acts">' + acts + '</div></div>';
      }).join('') + '</div>';
      h += '<p class="pfc-help">Each person gets their own link. It opens their chores in any phone browser, with no app, account or paid plan. They can check chores off and see who did what, but can\u2019t change chores, people or pets. Turning a link off stops it right away.</p>';
      if(S.people.length < 20) h += '<div class="pfc-addrow"><input type="text" maxlength="24" placeholder="Add a name" data-pfc-newname aria-label="Add a family member"><button type="button" class="pfc-btn2" data-pfc-addperson>Add</button></div>';
      if(!canShare) h += '<div class="pfc-note">Family links need an internet connection to Pawfolio. You can still keep chores on this phone.</div>';
      if(host.familyNote) h += '<div class="pfc-note">' + host.familyNote + '</div>';
      var ps = pets();
      h += '<div class="pfc-sec"><h3>Pets</h3><span>From Pet Profiles</span></div><div class="pfc-card">' +
        (ps.length ? ps.map(function(p){ return '<div class="pfc-mem"><div class="pfc-mtop"><span class="pfc-av" style="background:var(--pfc-soft)">🐾</span><span class="pfc-minfo" style="font-weight:600">' + esc(p.name) + '</span></div></div>'; }).join('') : '<div class="pfc-empty pfc-flat">Add your pets in Pet Profiles and they\u2019ll show up here.</div>') + '</div>';
      return h;
    }
    function render(){
      var vm = ownerVm(S, pets(), tz);
      var body = view === 'today' ? renderToday(vm, { allDone: opt.allDone, emptyHtml: starterHtml(), busy: {} }) : view === 'activity' ? renderActivity(vm, opt) : view === 'chores' ? renderChores(vm) : renderFamily();
      var focus = document.activeElement && document.activeElement.hasAttribute && document.activeElement.hasAttribute('data-pfc-newname') ? document.activeElement.value : null;
      root.innerHTML = metaLine(vm) + tabs() + '<div data-pfc-body>' + body + '</div>';
      if(focus != null){ var i = root.querySelector('[data-pfc-newname]'); if(i){ i.value = focus; i.focus(); } }
    }

    /* ---- actions ---- */
    function markDone(cid, slot, reason, note){
      var o = ownerOf(S), day = dayIn(tz);
      var have = S.log.filter(function(e){ return e.choreId === cid && e.slot === slot && e.day === day; })[0];
      if(have){ render(); say(alreadyMsg(have, tz)); return; }
      var e = { id: 'l' + uid(), choreId: cid, slot: slot, day: day, by: o.id, name: o.name, at: Date.now(), pending: true };
      if(reason){ e.status = 'skipped'; e.reason = reason; if(note) e.note = note; }
      S.log.push(e); save(); render();
      var c = S.chores.filter(function(x){ return x.id === cid; })[0];
      say((c ? c.name : 'Chore') + (reason ? ' skipped · ' + reasonText(e) : ' marked done'), function(){ undo(e.id); });
      syncSoon();
    }
    function markSkip(cid, slot){
      var c = S.chores.filter(function(x){ return x.id === cid; })[0];
      skipSheet(slotTitle(c, slot), function(reason, note){ markDone(cid, slot, reason, note); });
    }
    function undo(id){
      var e = S.log.filter(function(x){ return x.id === id; })[0]; if(!e) return;
      S.log = S.log.filter(function(x){ return x.id !== id; });
      if(e.srv) S.undo.push(e.srv);
      save(); render(); syncSoon();
    }
    function makeLink(p){
      var token = newToken();
      return sha256Hex(token).then(function(hash){
        host.tokenSet(p.id, token);
        p.link = { status: 'on', hash: hash, synced: false };
        p.lastSeen = null;
        S.shared = true; save(true); render();
        sync();
        openShare(p);
      });
    }
    function act(kind, id){
      var p = personById(id); if(!p) return;
      var key = kind + ':' + id;
      if((kind === 'off' || kind === 'remove') && confirmKey !== key){ confirmKey = key; render(); return; }
      confirmKey = null;
      if(kind === 'share') return openShare(p);
      if(kind === 'preview') return host.preview && host.preview(p, { S: S, pets: pets(), tz: tz, refresh: function(){ host.save(S); render(); } });
      if(kind === 'new') return makeLink(p);
      if(kind === 'off'){ p.link = { status: 'off' }; host.tokenSet(p.id, null); save(true); render(); say(p.name + '\u2019s link is turned off'); sync(); return; }
      if(kind === 'remove'){
        S.people = S.people.filter(function(x){ return x.id !== id; });
        S.chores.forEach(function(c){ if(c.who === id) c.who = 'any'; });
        host.tokenSet(id, null); save(true); render(); say(p.name + ' removed'); sync();
      }
    }
    function addPerson(){
      var i = root.querySelector('[data-pfc-newname]'), v = i ? i.value.trim().slice(0, 24) : '';
      if(!v) { if(i) i.focus(); return; }
      var used = S.people.map(function(p){ return p.color; });
      var color = COLORS.filter(function(c){ return used.indexOf(c) < 0; })[0] || COLORS[S.people.length % COLORS.length];
      var p = { id: 'p' + uid(), name: v, color: color, link: { status: 'none' } };
      S.people.push(p); i.value = ''; save(true);
      if(host.canShare && !host.canShare()) { render(); return; }
      makeLink(p);
    }
    function starter(){
      var ps = pets(), n = 0;
      ps.slice(0, 6).forEach(function(p){ S.chores.push({ id: 'c' + uid() + (n++), name: 'Feed ' + p.name, icon: '🍽️', petId: p.id, petName: p.name, freq: 'daily', slots: [{ label: 'Breakfast', time: '07:00' }, { label: 'Dinner', time: '17:30' }], who: 'any', trackFrom: dayIn(tz) }); });
      S.chores.push({ id: 'c' + uid() + 'w', name: 'Fresh water bowls', icon: '💧', petId: 'all', freq: 'daily', slots: [{ label: '', time: '08:00' }], who: 'any', trackFrom: dayIn(tz) });
      save(true); render(); syncSoon();
    }

    /* ---- sheets ---- */
    var openSheetEl = openSheet;
    function openShare(p){
      var token = host.tokenGet(p.id); if(!token) return;
      var url = host.linkFor(token);
      var s = openSheetEl('<h3>' + esc(p.name) + '\u2019s link</h3><p class="pfc-help" style="margin:0">Send this to ' + esc(p.name) + ' only. It opens their chores in any phone browser. Anyone who has it can check chores off as ' + esc(p.name) + ', so if it gets passed around, turn it off and make a new one.</p>' +
        '<div class="pfc-url">' + esc(url) + '</div><div class="pfc-actions"><button type="button" class="pfc-btn2" data-x>Close</button><button type="button" class="pfc-btn2" data-copy>Copy link</button><button type="button" class="pfc-btn" data-send>Send link</button></div>');
      s.querySelector('[data-x]').onclick = closeSheet;
      s.querySelector('[data-copy]').onclick = function(){
        if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(function(){ say('Link copied'); }, function(){ prompt('Copy this link:', url); });
        else prompt('Copy this link:', url);
      };
      s.querySelector('[data-send]').onclick = function(){ host.share(url, p, ownerOf(S).name); };
    }
    function openPerson(id){
      var p = personById(id); if(!p) return;
      var color = p.color;
      var s = openSheetEl('<h3>' + (p.owner ? 'Your name' : 'Edit ' + esc(p.name)) + '</h3>' + (p.owner ? '<p class="pfc-help" style="margin:0">Family links say \u201cShared by ' + esc(p.name) + '\u201d and show this name on your check-offs.</p>' : '') +
        '<label class="pfc-f" for="pfc-pname">Name</label><input type="text" id="pfc-pname" maxlength="24" value="' + esc(p.name) + '">' +
        '<label class="pfc-f">Color</label><div class="pfc-seg pfc-colors">' + COLORS.map(function(c){ return '<button type="button" data-c="' + c + '" aria-label="Color" aria-pressed="' + (c === color) + '" style="background:' + c + '"></button>'; }).join('') + '</div>' +
        '<div class="pfc-actions"><button type="button" class="pfc-btn2" data-x>Cancel</button><button type="button" class="pfc-btn" data-ok>Save</button></div>');
      s.querySelector('.pfc-colors').onclick = function(e){ var b = e.target.closest('[data-c]'); if(!b) return; color = b.getAttribute('data-c'); Array.prototype.forEach.call(s.querySelectorAll('[data-c]'), function(x){ x.setAttribute('aria-pressed', x === b); }); };
      s.querySelector('[data-x]').onclick = closeSheet;
      s.querySelector('[data-ok]').onclick = function(){
        var v = s.querySelector('#pfc-pname').value.trim().slice(0, 24); if(!v) return;
        p.name = v; p.color = color;
        if(p.owner) S.log.forEach(function(e){ if(e.by === p.id && e.day === dayIn(tz)) e.name = v; });
        save(true); closeSheet(); render(); syncSoon();
      };
    }
    function openChore(id){
      var c = S.chores.filter(function(x){ return x.id === id; })[0];
      var editing = !!c, ps = pets();
      var d = c ? JSON.parse(JSON.stringify(c)) : { id: 'c' + uid(), name: '', icon: '🍽️', petId: ps[0] ? ps[0].id : 'all', freq: 'daily', slots: [{ label: '', time: '08:00' }], who: 'any', everyN: 2, weekday: dow(dayIn(tz)), start: dayIn(tz) };
      if(!d.slots || !d.slots.length) d.slots = [{ label: '', time: '08:00' }];
      if(!d.everyN) d.everyN = 2;
      if(d.weekday == null) d.weekday = dow(dayIn(tz));
      var petOpts = '<option value="all">All pets</option>' + ps.map(function(p){ return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'; }).join('');
      if(d.petId !== 'all' && !ps.some(function(p){ return String(p.id) === String(d.petId); })) petOpts += '<option value="' + esc(d.petId) + '">' + esc(d.petName || 'Former pet') + '</option>';
      var everyOpts = ''; for(var n = 2; n <= 30; n++) everyOpts += '<option value="' + n + '">Every ' + n + ' days</option>';
      var s = openSheetEl('<h3>' + (editing ? 'Edit chore' : 'Add a chore') + '</h3>' +
        '<label class="pfc-f" for="pfc-cname">Chore</label><input type="text" id="pfc-cname" maxlength="60" placeholder="e.g. Feed ' + esc(ps[0] ? ps[0].name : 'the dog') + '">' +
        '<label class="pfc-f">Icon</label><div class="pfc-icons" data-icons>' + ICONS.map(function(i){ return '<button type="button" data-i="' + i + '" aria-pressed="' + (d.icon === i) + '">' + i + '</button>'; }).join('') + '</div>' +
        '<label class="pfc-f" for="pfc-cpet">Which pet</label><select id="pfc-cpet">' + petOpts + '</select>' +
        '<label class="pfc-f">How often</label><div class="pfc-seg" data-freq><button type="button" data-v="daily">Every day</button><button type="button" data-v="every">Every few days</button><button type="button" data-v="weekly">Once a week</button></div>' +
        '<div data-box="daily"><label class="pfc-f">Times of day</label><div class="pfc-times" data-times></div><button type="button" class="pfc-link" data-addtime>+ Add another time</button><div class="pfc-help" style="margin:2px 0 0">Each time is its own check-off, like Breakfast and Dinner.</div></div>' +
        '<div data-box="every"><label class="pfc-f" for="pfc-every">Every how many days</label><select id="pfc-every">' + everyOpts + '</select><div class="pfc-help" style="margin:4px 0 0" data-everyhelp></div></div>' +
        '<div data-box="weekly"><label class="pfc-f">Which day</label><div class="pfc-seg" data-wd>' + DAYS.map(function(x, i){ return '<button type="button" data-v="' + i + '">' + x + '</button>'; }).join('') + '</div></div>' +
        '<label class="pfc-f" for="pfc-who">Whose job</label><select id="pfc-who"><option value="any">Anyone</option>' + S.people.map(function(p){ return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'; }).join('') + '</select>' +
        '<div class="pfc-help" style="margin:4px 0 0">Anyone can still tap Done. This just shows whose turn it is.</div><div class="pfc-err" data-err hidden></div>' +
        '<div class="pfc-actions">' + (editing ? '<button type="button" class="pfc-danger" data-del>Delete</button>' : '') + '<button type="button" class="pfc-btn2" data-x>Cancel</button><button type="button" class="pfc-btn" data-ok>Save</button></div>');
      var q = function(sel){ return s.querySelector(sel); };
      q('#pfc-cname').value = d.name; q('#pfc-cpet').value = String(d.petId); q('#pfc-every').value = String(d.everyN); q('#pfc-who').value = d.who && personById(d.who) ? d.who : 'any';
      function times(){
        q('[data-times]').innerHTML = d.slots.map(function(sl, i){
          return '<div class="pfc-t"><input type="text" maxlength="20" placeholder="Label (optional)" data-sl="' + i + '" value="' + esc(sl.label) + '" aria-label="Label"><input type="time" data-st="' + i + '" value="' + esc(sl.time) + '" aria-label="Time">' + (d.slots.length > 1 ? '<button type="button" class="pfc-x" data-rmt="' + i + '" aria-label="Remove time">✕</button>' : '') + '</div>';
        }).join('');
      }
      function freq(){
        Array.prototype.forEach.call(s.querySelectorAll('[data-freq] button'), function(b){ b.setAttribute('aria-pressed', b.getAttribute('data-v') === d.freq); });
        Array.prototype.forEach.call(s.querySelectorAll('[data-wd] button'), function(b){ b.setAttribute('aria-pressed', +b.getAttribute('data-v') === +d.weekday); });
        Array.prototype.forEach.call(s.querySelectorAll('[data-box]'), function(b){ b.hidden = b.getAttribute('data-box') !== d.freq; });
        q('[data-everyhelp]').textContent = 'Counting from ' + (editing && c.freq === 'every' && d.start ? dayLabel(d.start, dayIn(tz)).replace(/^Today$/, 'today').replace(/^Yesterday$/, 'yesterday') : 'today') + '.';
      }
      function readTimes(){ Array.prototype.forEach.call(s.querySelectorAll('[data-sl]'), function(x){ d.slots[+x.getAttribute('data-sl')].label = x.value.trim().slice(0, 20); }); Array.prototype.forEach.call(s.querySelectorAll('[data-st]'), function(x){ d.slots[+x.getAttribute('data-st')].time = x.value; }); }
      times(); freq();
      q('[data-icons]').onclick = function(e){ var b = e.target.closest('[data-i]'); if(!b) return; d.icon = b.getAttribute('data-i'); Array.prototype.forEach.call(s.querySelectorAll('[data-i]'), function(x){ x.setAttribute('aria-pressed', x === b); }); };
      q('[data-freq]').onclick = function(e){ var b = e.target.closest('[data-v]'); if(!b) return; d.freq = b.getAttribute('data-v'); freq(); };
      q('[data-wd]').onclick = function(e){ var b = e.target.closest('[data-v]'); if(!b) return; d.weekday = +b.getAttribute('data-v'); freq(); };
      q('[data-addtime]').onclick = function(){ readTimes(); if(d.slots.length >= 6) return; d.slots.push({ label: '', time: '18:00' }); times(); };
      q('[data-times]').onclick = function(e){ var b = e.target.closest('[data-rmt]'); if(!b) return; readTimes(); d.slots.splice(+b.getAttribute('data-rmt'), 1); times(); };
      q('[data-x]').onclick = closeSheet;
      if(editing) q('[data-del]').onclick = function(){
        var b = q('[data-del]'); if(b.getAttribute('data-armed') !== '1'){ b.setAttribute('data-armed', '1'); b.textContent = 'Tap again to delete'; return; }
        S.chores = S.chores.filter(function(x){ return x.id !== c.id; });
        S.log = S.log.filter(function(e){ return e.choreId !== c.id; });
        save(true); closeSheet(); render(); say('Chore deleted'); syncSoon();
      };
      q('[data-ok]').onclick = function(){
        readTimes();
        var err = q('[data-err]'), name = q('#pfc-cname').value.trim().slice(0, 60);
        if(!name){ err.hidden = false; err.textContent = 'Give the chore a name.'; q('#pfc-cname').focus(); return; }
        if(d.freq === 'daily' && d.slots.some(function(x){ return !/^\d{2}:\d{2}$/.test(x.time || ''); })){ err.hidden = false; err.textContent = 'Each time of day needs a time.'; return; }
        d.name = name; d.petId = q('#pfc-cpet').value; d.who = q('#pfc-who').value; d.everyN = +q('#pfc-every').value;
        var pp = ps.filter(function(p){ return String(p.id) === String(d.petId); })[0];
        if(pp){ d.petId = pp.id; d.petName = pp.name; } else if(d.petId === 'all'){ delete d.petName; }
        if(d.freq === 'daily') d.slots.sort(function(a, b){ return hmMin(a.time) - hmMin(b.time); });
        if(d.freq === 'every' && !(editing && c.freq === 'every' && c.everyN === d.everyN)) d.start = dayIn(tz);
        // Activity counts "Missed" only from the day a chore was added or its schedule changed.
        var moved = !editing || c.freq !== d.freq || (d.freq === 'every' && +c.everyN !== +d.everyN) || (d.freq === 'weekly' && +c.weekday !== +d.weekday) ||
          (d.freq === 'daily' && (c.slots || []).length !== d.slots.length);
        if(moved || !d.trackFrom) d.trackFrom = dayIn(tz);
        if(editing){
          // A changed schedule changes what each check-off slot means; keep today's taps only if the times still line up.
          if(c.freq !== d.freq || (d.freq === 'daily' && c.slots.length !== d.slots.length)) S.log = S.log.filter(function(e){ return !(e.choreId === c.id && e.day === dayIn(tz) && e.pending); });
          S.chores = S.chores.map(function(x){ return x.id === c.id ? d : x; });
        } else S.chores.push(d);
        save(true); closeSheet(); render(); syncSoon();
      };
      if(!editing) setTimeout(function(){ try { q('#pfc-cname').focus(); } catch(e){} }, 50);
    }

    root.addEventListener('click', function(e){
      var t = e.target;
      var v = t.closest('[data-pfc-view]'); if(v){ view = v.getAttribute('data-pfc-view'); confirmKey = null; render(); if(view === 'today' || view === 'activity' || view === 'family') sync(); return; }
      var d = t.closest('[data-pfc-done]'); if(d){ var p = d.getAttribute('data-pfc-done').split('|'); markDone(p[0], +p[1]); return; }
      var sk = t.closest('[data-pfc-skip]'); if(sk){ var q2 = sk.getAttribute('data-pfc-skip').split('|'); markSkip(q2[0], +q2[1]); return; }
      var u = t.closest('[data-pfc-undo]'); if(u){ undo(u.getAttribute('data-pfc-undo')); return; }
      var tg = t.closest('[data-pfc-toggle]'); if(tg){ var k = tg.getAttribute('data-pfc-toggle'); opt[k] = !opt[k]; render(); return; }
      if(t.closest('[data-pfc-add]')){ openChore(null); return; }
      if(t.closest('[data-pfc-starter]')){ starter(); return; }
      var ed = t.closest('[data-pfc-edit]'); if(ed){ openChore(ed.getAttribute('data-pfc-edit')); return; }
      var a = t.closest('[data-pfc-act]'); if(a){ act(a.getAttribute('data-pfc-act'), a.getAttribute('data-id')); return; }
      var pe = t.closest('[data-pfc-person]'); if(pe){ openPerson(pe.getAttribute('data-pfc-person')); return; }
      if(t.closest('[data-pfc-addperson]')){ addPerson(); return; }
      if(confirmKey){ confirmKey = null; render(); }
    });
    root.addEventListener('keydown', function(e){
      if(e.key !== 'Enter') return;
      if(e.target.hasAttribute && e.target.hasAttribute('data-pfc-newname')){ e.preventDefault(); addPerson(); return; }
      var ed = e.target.closest && e.target.closest('[data-pfc-edit]'); if(ed) openChore(ed.getAttribute('data-pfc-edit'));
    });

    render();
    return {
      render: render,
      refresh: function(){ render(); return sync(); },
      state: function(){ return S; },
      reload: function(){ S = normalize(host.load(), host.ownerName()); render(); },
      show: function(v){ view = v; render(); }
    };
  };
})();

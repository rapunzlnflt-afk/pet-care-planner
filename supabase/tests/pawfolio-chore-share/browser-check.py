"""Phone-size browser check for the To-Do List (owner screen + family link page),
called Pet Chores in v3.62.0. Covers skips with reasons and the 7-day Activity.

Needs: python playwright + chromium, the fake backend running
(SERVE_ONLY=1 FN_PORT=8799 ./run.sh) and the repo served on :8100
(python3 -m http.server 8100 --bind 127.0.0.1 from the repo root).
  python3 browser-check.py <screenshot dir>
Live Supabase is never contacted: supabase-js is swapped for a stub whose
.rpc() calls the local fake (as a signed-in owner, RLS on) and the chores
function URL is routed to the local copy. Every other outside request is blocked.
"""
import json, sys, time, uuid, urllib.request
from playwright.sync_api import sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else '.'
APP = 'http://127.0.0.1:8100'
HOOK = 'http://127.0.0.1:8799'
LIVE = 'https://mpanuzarzcfgjbheepmj.supabase.co'
FN_PATH = '/functions/v1/pawfolio-chore-share'
OWNER = str(uuid.uuid4())
TODAY = time.strftime('%Y-%m-%d')

STUB = """
const HOOK = '%s';
function user(){ let u = localStorage.getItem('__fakeOwner'); return u; }
function chain(){ const r = { data: null, error: { message: 'not in this test' } };
  const p = new Proxy(function(){}, { get(t, k){ if(k === 'then') return (a, b) => Promise.resolve(r).then(a, b); return () => p; }, apply(){ return p; } }); return p; }
export function createClient(){
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: user() } } } }), signInAnonymously: async () => ({ data: { user: { id: user() } } }), onAuthStateChange(){ return { data: { subscription: { unsubscribe(){} } } }; } },
    rpc: async (fn, args) => { const r = await fetch(HOOK + '/__rpc', { method: 'POST', body: JSON.stringify({ user: user(), fn, args }) }); return r.json(); },
    from: () => chain(), functions: { invoke: async () => ({ data: null, error: { message: 'not in this test' } }) },
    channel: () => chain(), removeChannel(){}
  };
}
""" % HOOK

def sql(q):
    req = urllib.request.Request(HOOK + '/__sql', data=json.dumps({'sql': q}).encode(), method='POST')
    return json.loads(urllib.request.urlopen(req).read())

def route_all(ctx):
    def handle(route):
        url = route.request.url
        if url.startswith('https://esm.sh/@supabase/supabase-js'):
            return route.fulfill(status=200, content_type='application/javascript', body=STUB)
        if url.startswith(LIVE + FN_PATH):
            if route.request.method == 'OPTIONS':
                return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
            r = urllib.request.Request(HOOK + FN_PATH, data=route.request.post_data_buffer, method='POST', headers={'content-type': 'application/json'})
            try:
                resp = urllib.request.urlopen(r); body, status = resp.read(), resp.status
            except urllib.error.HTTPError as e:
                body, status = e.read(), e.code
            return route.fulfill(status=status, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=body)
        if url.startswith(APP) or url.startswith(HOOK):
            return route.continue_()
        return route.abort()
    ctx.route('**/*', handle)

errors = []
def watch(page, name):
    def on_console(m):
        if m.type == 'error':
            t = m.text
            # blocked outside requests (fonts, store checks) are expected in this sandbox
            if 'net::ERR_FAILED' in t or 'Failed to load resource' in t:
                return
            errors.append(f'[{name}] {t}')
    page.on('console', on_console)
    page.on('pageerror', lambda e: errors.append(f'[{name}] pageerror {e}'))

def shot(page, path, **kw):
    # a toast from the last tap would cover rows; hide it for the picture
    page.evaluate("var t=document.getElementById('pfc-toast'); if(t) t.hidden=true; if(!window.__keepScroll) window.scrollTo(0,0)")
    page.screenshot(path=path, **kw)

def ctx_for(b, init):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, timezone_id='America/New_York',
                        is_mobile=True, has_touch=True, service_workers='block')
    ctx.add_init_script(init)
    route_all(ctx)
    return ctx

def seed(paid):
    lic = {'status': 'active', 'src': 'ct', 'key': 'TEST-KEY', 'lastCheck': '__NOW__'} if paid else {'status': 'free', 'decidedOn': TODAY}
    data = {'schemaVersion': 1, 'pets': [{'__id': 1001, 'name': 'Biscuit', 'species': 'Dog'}, {'__id': 1002, 'name': 'Maple', 'species': 'Cat'}]}
    return """
if(!sessionStorage.getItem('__seeded')){
  sessionStorage.setItem('__seeded','1');
  localStorage.clear();
  localStorage.setItem('__fakeOwner', '%s');
  localStorage.setItem('petPlannerData_v1', %s);
  localStorage.setItem('petSitterInfo', JSON.stringify({'sitter-owner-name':'Mom Rivera'}));
  localStorage.setItem('petPlannerFirstSeen', '%s');
  localStorage.setItem('petPlannerSeenWelcome', '%s');
  localStorage.setItem('pawfolioLicense', %s.replace('__NOW__', new Date().toISOString()));
}
""" % (OWNER, json.dumps(json.dumps(data)), TODAY, TODAY, json.dumps(json.dumps(lic)))

SAMPLE = """
(() => {
  const C = window.PawfolioChores, today = C.util.dayIn(C.util.localTz()), wd = new Date(today + 'T12:00:00Z').getUTCDay();
  const S = C.normalizeOwner(null, 'Mom');
  S.people = [
    { id: 'm1', name: 'Mom', color: '#5B5BD6', owner: true, link: { status: 'none' } },
    { id: 'm2', name: 'Dad', color: '#d9822b', link: { status: 'none' } },
    { id: 'm3', name: 'Ava', color: '#d6457a', link: { status: 'none' } },
    { id: 'm4', name: 'Leo', color: '#2f9e65', link: { status: 'none' } }];
  S.chores = [
    { id: 'c1', name: 'Feed Biscuit', icon: '🍽️', petId: 1001, petName: 'Biscuit', freq: 'daily', slots: [{ label: 'Breakfast', time: '07:00' }, { label: 'Dinner', time: '17:30' }], who: 'm3' },
    { id: 'c2', name: 'Feed Maple', icon: '🐟', petId: 1002, petName: 'Maple', freq: 'daily', slots: [{ label: 'Morning', time: '07:00' }, { label: 'Evening', time: '18:00' }], who: 'any' },
    { id: 'c3', name: 'Clean the litter box', icon: '🧹', petId: 1002, petName: 'Maple', freq: 'daily', slots: [{ label: '', time: '19:00' }], who: 'm4' },
    { id: 'c4', name: 'Walk Biscuit', icon: '🐕', petId: 1001, petName: 'Biscuit', freq: 'daily', slots: [{ label: 'Morning', time: '07:30' }, { label: 'Afternoon', time: '15:30' }], who: 'm2' },
    { id: 'c5', name: 'Fresh water bowls', icon: '💧', petId: 'all', freq: 'daily', slots: [{ label: '', time: '08:00' }], who: 'any' },
    { id: 'c6', name: 'Brush Biscuit', icon: '🪥', petId: 1001, petName: 'Biscuit', freq: 'every', everyN: 3, start: C.util.addDays(today, -3), who: 'm1' },
    { id: 'c7', name: 'Wash pet beds', icon: '🛏️', petId: 'all', freq: 'weekly', weekday: wd, who: 'm1' }];
  S.chores.forEach(c => { c.trackFrom = C.util.addDays(today, -6); });
  S.rev = 2;
  localStorage.setItem('pawfolioChores', JSON.stringify(S));
})();
"""

def main():
    with sync_playwright() as p:
        b = p.chromium.launch()
        # ---------- Free user: gated ----------
        ctx = ctx_for(b, seed(False)); pg = ctx.new_page(); watch(pg, 'free')
        pg.goto(APP + '/index.html?tab=pet-chores'); pg.wait_for_timeout(1500)
        lock = pg.locator('#tab-pet-chores [data-pf-lock]')
        assert lock.count() == 1 and 'Pawfolio' in lock.inner_text(), 'free lock missing'
        assert not pg.locator('#pf-chores-root').is_visible(), 'root visible for free'
        assert pg.locator('#pf-chores-root .pfc-tabs').count() == 0, 'mounted for free'
        assert 'To-Do List' in pg.locator('#tab-pet-chores').inner_text(), 'lock card name'
        assert pg.locator('.sidebar-item[data-tab="pet-chores"]').text_content().strip().startswith('To-Do List'), pg.locator('.sidebar-item[data-tab="pet-chores"]').text_content()
        shot(pg, path=f'{OUT}/free-upsell.png')
        shot(pg, path=f'{OUT}/lock-card.png')
        pg.locator('#tab-pet-chores [data-pf-unlock]').click(); pg.wait_for_timeout(300)
        assert 'To-Do List and sharing doses' in pg.content() and 'Pet Chores' not in pg.inner_text('body'), 'unlock text'
        shot(pg, path=f'{OUT}/free-unlock-sheet.png')
        ctx.close()

        # ---------- Complete owner ----------
        ctx = ctx_for(b, seed(True)); pg = ctx.new_page(); watch(pg, 'owner')
        pg.goto(APP + '/index.html'); pg.wait_for_timeout(800)
        pg.evaluate(SAMPLE)
        pg.goto(APP + '/index.html?tab=pet-chores'); pg.wait_for_timeout(1200)
        assert pg.locator('#tab-pet-chores [data-pf-lock]').count() == 0, 'lock shown for paid'
        assert pg.locator('#pf-chores-root .pfc-tabs').count() == 1, 'owner not mounted'
        root = pg.locator('#pf-chores-root')
        # Owner adds a chore through the editor
        pg.click('[data-pfc-view="chores"]'); pg.click('#pf-chores-root [data-pfc-add]')
        pg.fill('#pfc-cname', 'Heartworm chew'); pg.click('[data-i="💊"]'); pg.select_option('#pfc-cpet', '1001')
        pg.click('[data-freq] [data-v="weekly"]')
        shot(pg, path=f'{OUT}/owner-editor.png')
        pg.click('.pfc-sheet [data-ok]'); pg.wait_for_timeout(200)
        assert 'Heartworm chew' in root.inner_text()
        shot(pg, path=f'{OUT}/owner-chores.png', full_page=False)
        # Family links
        pg.click('[data-pfc-view="family"]')
        tokens = {}
        for name in ['Dad', 'Ava', 'Leo']:
            mem = pg.locator('.pfc-mem', has_text=name)
            mem.locator('[data-pfc-act="new"]').click(); pg.wait_for_timeout(300)
            url = pg.locator('.pfc-url').inner_text()
            assert '/chores.html#t=' in url, url
            tokens[name] = url.split('#t=')[1]
            if name == 'Ava': shot(pg, path=f'{OUT}/owner-share-link.png')
            pg.click('.pfc-sheet [data-x]')
        pg.wait_for_timeout(1500)
        n = sql(f"select count(*)::int n from pawfolio_chore_people where owner_user = '{OWNER}' and token_hash is not null")[0]['n']
        assert n == 3, f'links on server: {n}'
        # some earlier days of history from the family, straight into the fake DB
        sql(f"""insert into pawfolio_chore_done (owner_user, chore_id, slot, day, person_id, actor_label, done_at)
          select c.owner_user, c.id, s.slot, (current_date - g.d), p.id, p.label, (current_date - g.d) + make_interval(hours => 12 + s.slot * 9 + g.d % 2)
          from pawfolio_chores c cross join generate_series(1, 5) g(d) cross join (values (0), (1)) s(slot)
          join pawfolio_chore_people p on p.owner_user = c.owner_user and p.local_id = (array['m2','m3','m4','m1'])[1 + (g.d + s.slot + length(c.local_id)) % 4]
          where c.owner_user = '{OWNER}' and c.freq = 'daily' and s.slot < jsonb_array_length(c.slots)
          on conflict do nothing""")
        # a few skips with different reasons, and a couple of missed (deleted check-offs)
        sql(f"""update pawfolio_chore_done d set status = 'skipped', reason = v.reason, note = v.note
          from pawfolio_chores c, (values ('c4', 0, 1, 'weather', null), ('c2', 1, 2, 'sick', null), ('c3', 0, 3, 'other', 'Out of litter, buying more'), ('c1', 1, 4, 'vet', null)) v(lid, slot, ago, reason, note)
          where c.id = d.chore_id and c.owner_user = '{OWNER}' and c.local_id = v.lid and d.slot = v.slot and d.day = current_date - v.ago""")
        sql(f"""delete from pawfolio_chore_done d using pawfolio_chores c where c.id = d.chore_id and c.owner_user = '{OWNER}'
          and ((c.local_id = 'c5' and d.day = current_date - 2) or (c.local_id = 'c3' and d.day = current_date - 1))""")
        # Owner taps Done on breakfast (overdue at 3 PM)
        pg.click('[data-pfc-view="today"]'); pg.wait_for_timeout(300)
        pg.locator('.pfc-row', has_text='Feed Maple').filter(has_text='Morning').locator('[data-pfc-done]').click()
        pg.wait_for_timeout(1500)
        r = sql(f"select actor_label from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.owner_user = '{OWNER}' and c.local_id = 'c2' and d.slot = 0 and d.day = current_date")
        assert r and r[0]['actor_label'] == 'Mom', r
        # Owner skips Walk Biscuit · Morning: reason sheet, Skip disabled until a reason
        pg.locator('.pfc-row', has_text='Walk Biscuit').filter(has_text='Morning').locator('[data-pfc-skip]').click(); pg.wait_for_timeout(200)
        sheet = pg.locator('.pfc-sheet')
        assert sheet.locator('[data-r]').count() == 7 and sheet.locator('[data-ok]').is_disabled(), 'skip sheet'
        for lab in ['Bad weather', 'Pet not feeling well', 'Vet\u2019s instructions', 'Pet is away (boarding, groomer, vet)', 'Ran out of food or supplies', 'Not needed today', 'Other']:
            assert lab in sheet.inner_text(), lab
        sheet.locator('[data-r="other"]').click()
        assert sheet.locator('#pfc-snote').is_visible() and sheet.locator('[data-ok]').is_disabled(), 'other needs a note'
        assert sheet.locator('#pfc-snote').get_attribute('maxlength') == '60'
        sheet.locator('[data-r="weather"]').click()
        assert not sheet.locator('#pfc-snote').is_visible() and not sheet.locator('[data-ok]').is_disabled()
        shot(pg, path=f'{OUT}/skip-sheet.png')
        sheet.locator('[data-ok]').click(); pg.wait_for_timeout(1500)
        r = sql(f"select status, reason, actor_label from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.owner_user = '{OWNER}' and c.local_id = 'c4' and d.slot = 0 and d.day = current_date")
        assert r and r[0] == {'status': 'skipped', 'reason': 'weather', 'actor_label': 'Mom'}, r
        row = pg.locator('.pfc-row.is-skipped', has_text='Walk Biscuit')
        assert 'Skipped by Mom · Bad weather ·' in row.inner_text(), row.inner_text()
        assert '1 skipped' in pg.locator('.pfc-sum').inner_text()
        pg.evaluate("window.__keepScroll = true; document.querySelector('.pfc-row.is-skipped').scrollIntoView({block: 'center'})")
        shot(pg, path=f'{OUT}/owner-today-skipped.png')
        pg.evaluate("window.__keepScroll = false")
        ctx_tokens = tokens

        # ---------- Ava's link ----------
        actx = ctx_for(b, ''); ap = actx.new_page(); watch(ap, 'ava')
        ap.goto(APP + '/chores.html#t=' + tokens['Ava']); ap.wait_for_selector('.pfc-sum', timeout=8000)
        assert '#t=' not in ap.url, 'token left in address bar'
        assert ap.locator('#title').inner_text() == 'For Biscuit & Maple today', ap.locator('#title').inner_text()
        assert ap.locator('#sub').inner_text() == 'Ava · Shared by Mom from Pawfolio', ap.locator('#sub').inner_text()
        assert ap.title() == 'To-Do Today', ap.title()
        assert 'Done by Mom at' in ap.inner_text('#app')
        assert 'Skipped by Mom · Bad weather' in ap.inner_text('#app'), 'link sees owner skip'
        shot(ap, path=f'{OUT}/link-today-header.png')
        # Ava skips with Other + a note
        ap.locator('.pfc-row', has_text='Clean the litter box').locator('[data-pfc-skip]').click(); ap.wait_for_timeout(200)
        ap.locator('.pfc-sheet [data-r="other"]').click()
        assert ap.locator('.pfc-sheet [data-ok]').is_disabled()
        ap.fill('#pfc-snote', 'Leo already did it at lunch')
        ap.locator('.pfc-sheet [data-ok]').click(); ap.wait_for_timeout(900)
        assert 'skipped · Leo already did it at lunch' in ap.locator('#pfc-toast').inner_text()
        assert 'Skipped by Ava · Leo already did it at lunch' in ap.locator('.pfc-row', has_text='Clean the litter box').inner_text()
        assert ap.locator('.pfc-row', has_text='Clean the litter box').locator('[data-pfc-undo]').count() == 1
        r = sql(f"select status, reason, note from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.owner_user = '{OWNER}' and c.local_id = 'c3' and d.day = current_date")
        assert r and r[0] == {'status': 'skipped', 'reason': 'other', 'note': 'Leo already did it at lunch'}, r
        ap.locator('.pfc-row', has_text='Fresh water bowls').locator('[data-pfc-done]').click(); ap.wait_for_timeout(800)
        assert ap.locator('.pfc-row', has_text='Fresh water bowls').locator('[data-pfc-undo]').count() == 1
        shot(ap, path=f'{OUT}/ava-today.png')
        shot(ap, path=f'{OUT}/ava-today-full.png', full_page=True)
        assert ap.locator('[data-pfc-add], [data-pfc-edit], [data-pfc-act]').count() == 0, 'link page can edit'
        ap.click('.pfc-bnav [data-v="activity"]'); ap.wait_for_timeout(300)
        txt = ap.inner_text('#app')
        assert 'This week' in txt and 'Day by day' in txt and 'skipped' in txt, txt[:400]
        assert ap.locator('.pfc-day').count() == 7, ap.locator('.pfc-day').count()
        assert ap.locator('.pfc-day.is-open').count() == 1, 'only today open'
        assert 'Bad weather' in ap.locator('.pfc-wk').inner_text() and 'missed' in ap.locator('.pfc-wk').inner_text(), ap.locator('.pfc-wk').inner_text()
        ap.locator('.pfc-dhead', has_text='Yesterday').click(); ap.wait_for_timeout(200)
        y = ap.locator('.pfc-day.is-open', has_text='Yesterday').inner_text()
        assert 'Missed' in y and 'Skipped by' in y and 'Bad weather' in y and 'Done by' in y, y
        shot(ap, path=f'{OUT}/ava-activity.png')
        ap.evaluate("window.__keepScroll = true; window.scrollTo(0, document.querySelectorAll('.pfc-sec')[1].getBoundingClientRect().top + scrollY - 12)")
        shot(ap, path=f'{OUT}/link-activity.png')
        ap.evaluate("window.__keepScroll = false")

        # ---------- Dad: stale page, double tap ----------
        dctx = ctx_for(b, ''); dp = dctx.new_page(); watch(dp, 'dad')
        dp.goto(APP + '/chores.html#t=' + tokens['Dad']); dp.wait_for_selector('.pfc-sum')
        # Ava taps Walk Biscuit · Afternoon while Dad's page is open
        ap.click('.pfc-bnav [data-v="today"]'); ap.wait_for_timeout(200)
        ap.locator('.pfc-row', has_text='Walk Biscuit').filter(has_text='Afternoon').locator('[data-pfc-done]').click(); ap.wait_for_timeout(600)
        dp.locator('.pfc-row', has_text='Walk Biscuit').filter(has_text='Afternoon').locator('[data-pfc-done]').click(); dp.wait_for_timeout(800)
        toast = dp.locator('#pfc-toast').inner_text()
        assert 'Already done by Ava' in toast, toast
        cnt = sql(f"select count(*)::int n from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.owner_user = '{OWNER}' and c.local_id = 'c4' and d.slot = 1 and d.day = current_date")[0]['n']
        assert cnt == 1, cnt
        dp.screenshot(path=f'{OUT}/dad-already-done.png')
        # Dad tries Done on what Mom skipped (stale page) -> already skipped
        dp.goto(APP + '/chores.html'); dp.wait_for_selector('.pfc-sum')
        cid = sql(f"select id::text from pawfolio_chores where owner_user = '{OWNER}' and local_id = 'c4'")[0]['id']
        # put a Done button for it on the page as a stale copy would have
        dp.evaluate("k => { const b = document.createElement('button'); b.setAttribute('data-pfc-done', k); b.id = 'stale'; document.querySelector('.pfc-list').appendChild(b); }", cid + '|0')
        dp.click('#stale'); dp.wait_for_timeout(800)
        toast = dp.locator('#pfc-toast').inner_text()
        assert 'Already skipped by Mom · Bad weather' in toast, toast

        # ---------- Owner sees family check-offs ----------
        pg.click('[data-pfc-view="activity"]'); pg.wait_for_timeout(1500)
        txt = root.inner_text()
        assert 'Ava' in txt and 'Fresh water bowls' in txt, 'owner did not pull'
        assert 'Skipped by Ava · Leo already did it at lunch' in txt, 'owner did not pull the skip'
        assert 'more still to do today' in txt
        assert pg.locator('#pf-chores-root .pfc-day').count() == 7
        shot(pg, path=f'{OUT}/owner-activity.png')
        pg.click('[data-pfc-view="today"]'); pg.wait_for_timeout(300)
        shot(pg, path=f'{OUT}/owner-today.png')
        shot(pg, path=f'{OUT}/owner-today-full.png', full_page=True)
        # Turn off Leo (two taps)
        pg.click('[data-pfc-view="family"]')
        leo = pg.locator('.pfc-mem', has_text='Leo')
        leo.locator('[data-pfc-act="off"]').click()
        assert 'Tap again' in leo.inner_text()
        pg.locator('.pfc-mem', has_text='Leo').locator('[data-pfc-act="off"]').click(); pg.wait_for_timeout(1500)
        assert 'turned off' in pg.locator('.pfc-mem', has_text='Leo').inner_text()
        shot(pg, path=f'{OUT}/owner-family.png')
        lctx = ctx_for(b, ''); lp = lctx.new_page(); watch(lp, 'leo')
        lp.goto(APP + '/chores.html#t=' + tokens['Leo']); lp.wait_for_timeout(1500)
        assert 'This link was turned off' in lp.inner_text('body') and 'Ask Mom to send you a new one.' in lp.inner_text('body')
        assert not lp.locator('.pfc-bnav').is_visible(), 'nav shown on turned-off page'
        shot(lp, path=f'{OUT}/link-turned-off.png')
        # Backups carry pawfolioChores but not the link secrets
        keys = pg.evaluate("window.pawfolioBuildBackupPayload ? window.pawfolioBuildBackupPayload().then(p => JSON.stringify(p)) : ''")
        assert 'pawfolioChores' in keys and tokens['Ava'] not in keys, 'backup'
        # Other tabs still open
        for t in ['overview', 'medications', 'pet-profiles']:
            pg.evaluate(f"window.goToTab('{t}')"); pg.wait_for_timeout(150)
            assert pg.locator(f'#tab-{t}').is_visible(), t
        # dark mode render of owner screen
        pg.evaluate("window.goToTab('pet-chores'); document.documentElement.setAttribute('data-theme','dark'); document.body && document.body.setAttribute('data-theme','dark')")
        pg.click('[data-pfc-view="today"]'); pg.wait_for_timeout(300)
        shot(pg, path=f'{OUT}/owner-today-dark.png')
        b.close()
    print('console errors:', len(errors))
    for e in errors: print('  ', e)
    print('browser check: OK')

main()

(function () {
    'use strict';

    /* ---------------- Settings (from config.js) ---------------- */
    const CFG = window.SECRET_SANTA_CONFIG || {};
    const firebaseConfig = CFG.firebase || {};
    const MIN_PARTICIPANTS = Math.max(2, CFG.minParticipants || 3);
    const MAX_PARTICIPANTS = CFG.maxParticipants || 100;
    const NAME_MAX = CFG.maxNameLength || 30;
    const EVENT_MAX = CFG.maxEventNameLength || 60;
    const ROOM_HOURS = Math.min(Math.max(CFG.roomExpiryHours || 24, 1), 24); // database rules allow max 24h
    const ROOM_TTL_MS = ROOM_HOURS * 60 * 60 * 1000;
    const WISH_MAX = Math.min(Math.max(CFG.maxWishlistItems || 5, 1), 8);
    const WISH_MIN = Math.min(Math.max(CFG.minWishlistItems == null ? 1 : CFG.minWishlistItems, 0), WISH_MAX);
    const ITEM_MAX = CFG.maxItemLength || 80;
    const LINK_MAX = 2000;
    const PLACEHOLDERS = ['e.g. Running shoes', 'e.g. Wrist watch', 'e.g. A cosy hoodie', 'e.g. Coffee mug', 'e.g. A good book', 'e.g. Headphones', 'e.g. Desk plant', 'e.g. Chocolates'];

    const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
    const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
    const LOCKED_MSG = 'This Secret Santa draw has already started. New participants can no longer join.';
    const LAST_KEY = 'ss_last_room';

    const $ = (id) => document.getElementById(id);
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const reduceMotion = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const wait = (ms) => new Promise((r) => setTimeout(r, reduceMotion ? 0 : ms));
    const hoursText = ROOM_HOURS + ' hour' + (ROOM_HOURS === 1 ? '' : 's');

    let auth, db, createEditor, joinEditor;
    const S = {
        uid: null, booted: false, code: null, ref: null, room: undefined, everSaw: false,
        currentView: 'loading', busy: false, revealing: false, endingRoom: false, editing: false, joinMode: null,
        seen: new Set(), firstList: true, timers: {}, loadTimer: null,
        connTimer: null, everConnected: false, offset: 0
    };
    const serverNow = () => Date.now() + S.offset;

    /* ---------------- Boot ---------------- */
    function init() {
        makeSnow();
        createEditor = wishEditor($('createWish'));
        joinEditor = wishEditor($('joinWish'));
        createEditor.set([]);
        applySettingsToPage();
        bindUI();
        if (typeof firebase === 'undefined') {
            return fatal('📡', "Couldn't load Secret Santa", 'The page could not reach Firebase. Check your internet connection and try again.', true);
        }
        if (!window.SECRET_SANTA_CONFIG || !isConfigured()) { show('setup'); return; }
        try {
            firebase.initializeApp(firebaseConfig);
            auth = firebase.auth();
            db = firebase.database();
        } catch (e) {
            console.error(e);
            return fatal('⚠️', 'Firebase configuration problem', 'Check the firebase values in config.js.', false);
        }
        db.ref('.info/serverTimeOffset').on('value', (s) => { S.offset = s.val() || 0; });
        watchConnection();
        auth.onAuthStateChanged(onAuth);
        window.addEventListener('popstate', () => { if (S.booted) route(); });
    }

    function applySettingsToPage() {
        $('createEvent').maxLength = EVENT_MAX;
        $('createName').maxLength = NAME_MAX;
        $('joinName').maxLength = NAME_MAX;
        $('footerText').textContent = 'No sign-ups. Just names and wishlists, and rooms expire after ' + hoursText + '.';
        const limit = 'Up to ' + WISH_MAX + ' item' + (WISH_MAX === 1 ? '' : 's');
        const help = (WISH_MIN === 0 ? 'Optional. ' : '') + 'Things you\u2019d love to get. Links are optional; no link means any brand or style works.';
        document.querySelectorAll('.wish-limit').forEach((n) => { n.textContent = limit; });
        document.querySelectorAll('.wish-help').forEach((n) => { n.textContent = help; });
    }

    function isConfigured() {
        return ['apiKey', 'databaseURL', 'projectId', 'appId'].every((k) => {
            const v = firebaseConfig[k];
            return typeof v === 'string' && v && !v.includes('PASTE_');
        });
    }

    async function onAuth(user) {
        if (!user) {
            try { await auth.signInAnonymously(); }
            catch (e) {
                console.error(e);
                const code = String((e && e.code) || '');
                if (code.includes('operation-not-allowed') || code.includes('admin-restricted')) {
                    fatal('🔑', 'Anonymous sign-in is turned off', 'In the Firebase console, enable Authentication → Sign-in method → Anonymous, then reload this page.', true);
                } else {
                    fatal('📡', "Couldn't connect", "We couldn't connect to Secret Santa. Check your connection and try again.", true);
                }
            }
            return;
        }
        S.uid = user.uid;
        if (!S.booted) { S.booted = true; route(); }
    }

    function watchConnection() {
        db.ref('.info/connected').on('value', (snap) => {
            clearTimeout(S.connTimer);
            const banner = $('offline');
            if (snap.val() === true) { S.everConnected = true; banner.classList.remove('show'); }
            else S.connTimer = setTimeout(() => banner.classList.add('show'), S.everConnected ? 1500 : 6000);
        });
    }

    function bindUI() {
        $('goCreate').onclick = () => { setError('createError', ''); show('create'); focusSoon('createEvent'); };
        $('goJoin').onclick = showJoinCode;
        document.querySelectorAll('[data-home]').forEach((b) => { b.onclick = goHome; });
        $('brandLink').onclick = (e) => { e.preventDefault(); goHome(); };
        $('createForm').onsubmit = onCreate;
        $('codeForm').onsubmit = onCodeSubmit;
        $('joinForm').onsubmit = onJoin;
        $('joinCancel').onclick = () => { S.editing = false; render(); };
        $('copyLink').onclick = () => copyText(inviteLink(), 'Invitation link copied');
        $('copyCode').onclick = () => copyText(S.code, 'Room code copied');
        $('waitLink').onclick = (e) => e.target.select();
        $('startBtn').onclick = onStartDraw;
        $('editBtn').onclick = () => { if (S.busy) return; S.editing = true; render(); };
        $('endBtnWait').onclick = onEndRoom;
        $('endBtnReveal').onclick = onEndRoom;
        $('revealBtn').onclick = onReveal;
        $('hideBtn').onclick = hideRecipient;
        $('downloadBtn').onclick = onDownload;
        $('returnLink').onclick = () => { const r = lastRoom(); if (r) navigate(r.code); };
    }

    /* ---------------- Wishlist editor ---------------- */
    function wishEditor(root) {
        const rowsEl = root.querySelector('.wish-rows');
        const addBtn = root.querySelector('.wish-add');

        function refresh() {
            const rows = Array.from(rowsEl.children);
            rows.forEach((row, i) => {
                row.querySelector('.wish-num').textContent = String(i + 1);
                row.querySelector('.wish-name').placeholder = PLACEHOLDERS[i] || 'Another idea';
                row.querySelector('.wish-remove').hidden = rows.length === 1;
            });
            addBtn.hidden = rows.length >= WISH_MAX;
        }

        function addRow(item) {
            if (rowsEl.children.length >= WISH_MAX) return null;
            const row = el('div', 'wish-row');
            const fields = el('div', 'wish-fields');
            const name = el('input', 'input wish-name');
            name.maxLength = ITEM_MAX;
            name.autocomplete = 'off';
            name.setAttribute('aria-label', 'Product');
            name.value = (item && item.item) || '';
            const link = el('input', 'input wish-link');
            link.type = 'url';
            link.inputMode = 'url';
            link.maxLength = LINK_MAX;
            link.placeholder = 'Product link (optional)';
            link.setAttribute('aria-label', 'Product link (optional)');
            link.setAttribute('autocapitalize', 'off');
            link.spellcheck = false;
            link.autocomplete = 'off';
            link.value = (item && item.link) || '';
            const rm = el('button', 'wish-remove', '×');
            rm.type = 'button';
            rm.setAttribute('aria-label', 'Remove this item');
            rm.onclick = () => { row.remove(); refresh(); };
            fields.append(name, link);
            row.append(el('span', 'wish-num'), fields, rm);
            rowsEl.append(row);
            refresh();
            return name;
        }

        addBtn.onclick = () => { const input = addRow(); if (input) input.focus(); };

        return {
            set(items) {
                rowsEl.replaceChildren();
                const list = items && items.length ? items.slice(0, WISH_MAX) : [null];
                list.forEach((it) => addRow(it));
            },
            read() {
                const items = [];
                const rows = Array.from(rowsEl.children);
                for (let i = 0; i < rows.length; i++) {
                    const nameIn = rows[i].querySelector('.wish-name');
                    const linkIn = rows[i].querySelector('.wish-link');
                    const item = cleanName(nameIn.value);
                    const rawLink = linkIn.value.trim();
                    if (!item && !rawLink) continue;
                    if (!item) return { error: 'Add a product name for item ' + (i + 1) + '.', focus: nameIn };
                    if (item.length > ITEM_MAX) return { error: 'Please keep item ' + (i + 1) + ' to ' + ITEM_MAX + ' characters or fewer.', focus: nameIn };
                    const entry = { item };
                    if (rawLink) {
                        const href = normalizeLink(rawLink);
                        if (!href) return { error: 'The link for \u201C' + item + '\u201D doesn\u2019t look right. Paste the full product link, or leave it empty.', focus: linkIn };
                        entry.link = href;
                    }
                    items.push(entry);
                }
                if (items.length < WISH_MIN) {
                    const first = rowsEl.querySelector('.wish-name');
                    return { error: WISH_MIN === 1 ? 'Add at least one item to your wishlist.' : 'Add at least ' + WISH_MIN + ' items to your wishlist.', focus: first };
                }
                if (items.length > WISH_MAX) return { error: 'You can add up to ' + WISH_MAX + ' items.' };
                return { items };
            }
        };
    }

    // Accepts a full link, a bare "amazon.in/..." link, or a whole share message; returns a safe http(s) link or null.
    function normalizeLink(raw) {
        let s = String(raw || '').trim();
        if (!s) return null;
        const found = s.match(/https?:\/\/[^\s<>"']+/i);
        if (found) s = found[0];
        else if (/\s/.test(s)) s = s.split(/\s+/).find((w) => /\.[a-z]{2,}/i.test(w)) || '';
        if (!s) return null;
        if (!/^https?:\/\//i.test(s)) {
            if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null; // other schemes (javascript:, mailto:, ...) not allowed
            s = 'https://' + s;
        }
        try {
            const u = new URL(s);
            if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname.includes('.')) return null;
            return u.href.length <= LINK_MAX ? u.href : null;
        } catch (e) { return null; }
    }

    function wishlistOf(person) {
        const w = person && person.wishlist;
        const arr = Array.isArray(w) ? w : (w && typeof w === 'object' ? Object.values(w) : []);
        return arr
            .filter((x) => x && typeof x.item === 'string' && x.item.trim())
            .slice(0, WISH_MAX)
            .map((x) => ({ item: x.item, link: x.link ? normalizeLink(x.link) : null }));
    }

    /* ---------------- Routing ---------------- */
    function baseUrl() { return location.href.split('#')[0].split('?')[0]; }
    function inviteLink() { return baseUrl() + '?room=' + S.code; }
    function normalizeCode(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

    function navigate(code) {
        const url = code ? baseUrl() + '?room=' + encodeURIComponent(code) : baseUrl();
        try { history.pushState(null, '', url); }
        catch (e) { location.href = url; return; }
        route();
    }
    function goHome() { if (S.booted) navigate(null); }

    function route() {
        const raw = new URLSearchParams(location.search).get('room');
        if (raw === null) { leaveRoom(); renderLanding(); return; }
        const code = normalizeCode(raw);
        if (!CODE_RE.test(code)) {
            leaveRoom();
            showMessage({
                icon: '🔎', title: 'Invalid room code',
                text: 'Room codes are 8 letters and numbers, like K7M2QX9P. Check the link or ask the host to send it again.',
                primary: { label: 'Enter a room code', onClick: () => { goHome(); showJoinCode(); } },
                secondary: { label: 'Back to home', onClick: goHome }
            });
            return;
        }
        openRoom(code);
    }

    function showJoinCode() { $('codeInput').value = ''; setError('codeError', ''); show('joincode'); focusSoon('codeInput'); }

    function onCodeSubmit(e) {
        e.preventDefault();
        const v = $('codeInput').value;
        let raw = v;
        const m = String(v).match(/[?&]room=([^&#\s]+)/i);
        if (m) { try { raw = decodeURIComponent(m[1]); } catch (x) { raw = m[1]; } }
        const code = normalizeCode(raw);
        if (!code) return setError('codeError', 'Please enter a room code.');
        if (!CODE_RE.test(code)) return setError('codeError', 'That room code is not valid. Room codes have 8 letters and numbers, like K7M2QX9P.');
        setError('codeError', '');
        navigate(code);
    }

    /* ---------------- Live room subscription ---------------- */
    function openRoom(code, force) {
        if (!force && S.code === code && S.ref) { render(); return; }
        leaveRoom();
        Object.assign(S, { code, room: undefined, everSaw: false, seen: new Set(), firstList: true, endingRoom: false, editing: false, joinMode: null });
        $('loadingText').textContent = 'Opening room…';
        show('loading');
        S.ref = db.ref('rooms/' + code);
        S.ref.on('value', onRoomValue, onRoomError);
        S.loadTimer = setTimeout(() => {
            if (S.room === undefined && S.code === code) {
                showMessage({
                    icon: '📡', title: "Can't reach Secret Santa",
                    text: "We couldn't connect to the server. Check your internet connection and try again.",
                    primary: { label: 'Try again', onClick: () => openRoom(code, true) },
                    secondary: { label: 'Back to home', onClick: goHome }
                });
            }
        }, 12000);
    }

    function onRoomValue(snap) {
        clearTimeout(S.loadTimer);
        const v = snap.val();
        if (v) S.everSaw = true;
        S.room = v;
        render();
    }

    function onRoomError(err) {
        console.warn('Room read failed', err);
        clearTimeout(S.loadTimer);
        S.ref = null;
        S.room = null;
        showGone('unavailable');
    }

    function detach() {
        if (S.ref) { S.ref.off('value', onRoomValue); S.ref = null; }
        clearTimeout(S.loadTimer);
        Object.keys(S.timers).forEach((k) => clearTimeout(S.timers[k]));
        S.timers = {};
    }
    function leaveRoom() { detach(); S.code = null; S.room = undefined; }

    function scheduleRender(key, delay) {
        clearTimeout(S.timers[key]);
        if (delay > 0 && delay < 2147483000) S.timers[key] = setTimeout(render, delay);
    }

    /* ---------------- Rendering ---------------- */
    function render() {
        if (!S.code || S.room === undefined) return;
        const room = S.room;
        if (room === null) { detach(); return showGone(S.endingRoom ? 'ended' : S.everSaw ? 'closed' : 'notfound'); }
        const meta = room.meta || {};
        if (!meta.expiresAt || meta.expiresAt <= serverNow()) {
            const ref = S.ref;
            detach();
            if (ref) ref.remove().catch(() => { }); // best-effort cleanup of expired rooms
            return showGone('expired');
        }
        scheduleRender('expiry', meta.expiresAt - serverNow() + 1000);

        const me = (room.participants || {})[S.uid];
        const isHost = meta.hostUid === S.uid;
        if (me) rememberRoom(S.code, meta.eventName);

        if (meta.status === 'open') {
            if (me && !S.editing) renderWaiting(room, isHost);
            else renderJoin(room, !!me);
        } else {
            S.editing = false;
            if (me) renderReveal(room, isHost);
            else renderLocked(room);
        }
    }

    function sortedPeople(room) {
        return Object.entries(room.participants || {})
            .map(([id, p]) => ({ id, name: p.name, joinedAt: p.joinedAt || 0, isHost: id === room.meta.hostUid }))
            .sort((a, b) => (b.isHost - a.isHost) || (a.joinedAt - b.joinedAt));
    }

    function renderLanding() {
        const r = lastRoom();
        const link = $('returnLink');
        if (r) { link.hidden = false; link.textContent = 'Return to ' + r.eventName + ' →'; } else link.hidden = true;
        show('landing');
    }

    function renderJoin(room, editing) {
        const meta = room.meta;
        const people = sortedPeople(room);
        const host = (room.participants || {})[meta.hostUid];
        $('joinEyebrow').textContent = editing ? 'Edit your details' : 'You\u2019re invited';
        $('joinEvent').textContent = meta.eventName;
        $('joinHost').textContent = host ? 'Hosted by ' + host.name : 'Secret Santa';
        $('joinCount').textContent = people.length === 1 ? '1 person has joined' : people.length + ' people have joined';
        const mode = editing ? 'edit' : 'join';
        if (S.currentView !== 'join' || S.joinMode !== mode) {
            S.joinMode = mode;
            const me = editing ? room.participants[S.uid] : null;
            $('joinName').value = me ? me.name : '';
            joinEditor.set(me ? wishlistOf(me) : []);
            $('joinBtn').textContent = editing ? 'Save Changes' : 'Join the Room';
            $('joinCancel').hidden = !editing;
            $('joinFine').hidden = editing;
            setError('joinError', '');
            show('join');
            if (!editing) focusSoon('joinName');
        }
    }

    function renderWaiting(room, isHost) {
        const meta = room.meta;
        const people = sortedPeople(room);
        $('waitEvent').textContent = meta.eventName;
        $('waitCode').textContent = S.code;
        $('waitLink').value = inviteLink();
        $('waitCount').textContent = String(people.length);
        renderPeople(people);
        $('hostPanel').hidden = !isHost;
        $('guestPanel').hidden = isHost;
        $('endBtnWait').hidden = !isHost;
        if (isHost) {
            const need = MIN_PARTICIPANTS - people.length;
            $('startBtn').disabled = need > 0 || S.busy;
            $('startHint').textContent = need > 0
                ? 'Add at least ' + need + ' more ' + (need === 1 ? 'person' : 'people') + ' to start (minimum ' + MIN_PARTICIPANTS + ').'
                : 'Everyone who has joined so far (' + people.length + ') will be included. Late joiners won\u2019t be.';
        }
        $('waitExpires').textContent = 'Room closes in ' + relTime(meta.expiresAt);
        show('waiting');
    }

    function renderPeople(people) {
        const items = people.map((p, i) => {
            const li = el('li', 'person');
            if (!S.firstList && !S.seen.has(p.id)) li.classList.add('is-new');
            S.seen.add(p.id);
            const av = el('span', 'avatar', initial(p.name));
            av.style.background = avatarColor(p.name);
            li.append(el('span', 'person-num', String(i + 1)), av, el('span', 'person-name', p.name));
            if (p.isHost) li.append(el('span', 'badge badge-host', 'Host'));
            if (p.id === S.uid) li.append(el('span', 'badge badge-you', 'You'));
            return li;
        });
        $('waitList').replaceChildren(...items);
        S.firstList = false;
    }

    function renderReveal(room, isHost) {
        const meta = room.meta;
        $('revEvent').textContent = meta.eventName;
        const n = meta.drawCount || Object.keys(room.participants || {}).length;
        $('revCount').textContent = n + ' people are in this draw. You can come back any time to see your recipient again.';
        $('revHost').hidden = !isHost;
        if (S.currentView !== 'reveal') { resetReveal(); show('reveal'); }
    }

    function renderLocked(room) {
        showMessage({
            icon: '🔒', title: room.meta.eventName, text: LOCKED_MSG,
            note: 'Already joined from another device or browser? Open the invitation link there to see your recipient.',
            primary: { label: 'Back to home', onClick: goHome }
        });
    }

    function showGone(kind) {
        forgetRoom(S.code);
        const home = { label: 'Back to home', onClick: goHome };
        const map = {
            notfound: ['🔍', 'Room not found', 'We couldn\u2019t find a room with the code ' + S.code + '. Double-check the code, or ask the host for a fresh invitation link.', { label: 'Try another code', onClick: () => { goHome(); showJoinCode(); } }],
            closed: ['🎁', 'This room has been closed', 'The host ended this Secret Santa, and its data has been deleted.', null],
            ended: ['✨', 'Room ended', 'The room and all its data have been deleted. Thanks for hosting!', null],
            expired: ['⏳', 'This room has expired', 'Secret Santa rooms are kept for ' + hoursText + ' only, so this one is no longer available.', null],
            unavailable: ['⏳', 'This room is no longer available', 'It may have expired or been closed by the host.', null]
        };
        const [icon, title, text, primary] = map[kind];
        showMessage({ icon, title, text, primary: primary || home, secondary: primary ? home : null });
    }

    /* ---------------- Database writes ---------------- */
    // Atomic transaction on the current room.
    // mutate(room) returns: undefined = save changes, a string = fail with that message, null = do nothing.
    async function changeRoom(mutate) {
        let error = null;
        await withTimeout(db.ref('rooms/' + S.code).transaction((room) => {
            error = null;
            if (!room) { error = 'This room is no longer available.'; return; }
            const r = mutate(room);
            if (r === undefined) return room;
            if (typeof r === 'string') error = r;
            return; // abort
        }), 15000);
        if (error) throw userError(error);
    }

    async function createRoomInDb(eventName, hostName, wishlist) {
        for (let attempt = 0; attempt < 5; attempt++) {
            const code = randomCode();
            const now = serverNow();
            const host = { name: hostName, joinedAt: now, isHost: true };
            if (wishlist.length) host.wishlist = wishlist;
            const room = {
                meta: { eventName, hostUid: S.uid, createdAt: now, expiresAt: now + ROOM_TTL_MS, status: 'open' },
                participants: { [S.uid]: host }
            };
            const res = await withTimeout(db.ref('rooms/' + code).transaction((cur) => (cur === null ? room : undefined)), 15000);
            if (res.committed) return code;
        }
        throw userError('Could not create a room right now. Please try again.');
    }

    function saveMe(name, wishlist) {
        return changeRoom((room) => {
            const meta = room.meta || {};
            const people = room.participants || (room.participants = {});
            const me = people[S.uid];
            if (!meta.expiresAt || meta.expiresAt <= serverNow()) return 'This room has expired.';
            if (meta.status !== 'open') return me ? 'The draw has started, so details can no longer be changed.' : LOCKED_MSG;
            const problem = nameError(name, room, S.uid);
            if (problem) return problem;
            if (!me && Object.keys(people).length >= MAX_PARTICIPANTS) return 'This room is full (maximum ' + MAX_PARTICIPANTS + ' people).';
            const updated = me ? Object.assign({}, me, { name }) : { name, joinedAt: serverNow(), isHost: false };
            if (wishlist.length) updated.wishlist = wishlist; else delete updated.wishlist;
            people[S.uid] = updated;
        });
    }

    /* Random derangement: shuffle everyone into a random circle and give to the next person.
       Nobody gets themselves, everyone gives once and receives once. */
    function makeAssignments(ids) {
        const order = ids.slice();
        for (let i = order.length - 1; i > 0; i--) {
            const j = randomInt(i + 1);
            [order[i], order[j]] = [order[j], order[i]];
        }
        const out = {};
        order.forEach((giver, i) => { out[giver] = order[(i + 1) % order.length]; });
        return out;
    }
    function isValidDraw(ids, map) {
        const received = new Set(Object.values(map));
        return ids.length === Object.keys(map).length && received.size === ids.length &&
            ids.every((id) => map[id] && map[id] !== id && received.has(id));
    }

    /* ---------------- Actions ---------------- */
    async function onCreate(e) {
        e.preventDefault();
        if (S.busy) return;
        const eventName = cleanName($('createEvent').value);
        const hostName = cleanName($('createName').value);
        if (!eventName) return setError('createError', 'Please enter an event name.');
        if (eventName.length > EVENT_MAX) return setError('createError', 'Please keep the event name to ' + EVENT_MAX + ' characters or fewer.');
        if (!hostName) return setError('createError', 'Please enter your name.');
        if (hostName.length > NAME_MAX) return setError('createError', 'Please keep your name to ' + NAME_MAX + ' characters or fewer.');
        const w = createEditor.read();
        if (w.error) { setError('createError', w.error); if (w.focus) w.focus.focus(); return; }
        setError('createError', '');
        const btn = $('createBtn');
        setBusy(btn, true, 'Creating room…');
        try {
            const code = await createRoomInDb(eventName, hostName, w.items);
            rememberRoom(code, eventName);
            $('createForm').reset();
            createEditor.set([]);
            navigate(code);
            toast('Room created! Now share the invitation link.');
        } catch (err) {
            setError('createError', /permission/i.test(String(err && (err.code || err.message)))
                ? 'Couldn\u2019t create the room. Check that the database rules are published and Anonymous sign-in is enabled.'
                : errMsg(err));
        } finally { setBusy(btn, false); }
    }

    async function onJoin(e) {
        e.preventDefault();
        if (S.busy || !S.room) return;
        const editing = S.joinMode === 'edit';
        const name = cleanName($('joinName').value);
        const problem = nameError(name, S.room, S.uid);
        if (problem) { setError('joinError', problem); $('joinName').focus(); return; }
        const w = joinEditor.read();
        if (w.error) { setError('joinError', w.error); if (w.focus) w.focus.focus(); return; }
        setError('joinError', '');
        const btn = $('joinBtn');
        setBusy(btn, true, editing ? 'Saving…' : 'Joining…');
        try {
            await saveMe(name, w.items);
            if (editing) { S.editing = false; toast('Your details are saved'); }
            else toast('Welcome, ' + name + '! 🎄');
        } catch (err) { setError('joinError', errMsg(err)); }
        finally { setBusy(btn, false); render(); }
    }

    async function onStartDraw() {
        if (S.busy || !S.room) return;
        const n = Object.keys(S.room.participants || {}).length;
        if (n < MIN_PARTICIPANTS) return toast('You need at least ' + MIN_PARTICIPANTS + ' participants to start the draw.', 'error');
        const ok = await modal({
            title: 'Start Secret Santa?',
            text: 'Everyone who has joined (currently ' + n + ') will be included. The room locks immediately: nobody else can join and details can\u2019t be changed. This can\u2019t be undone.',
            okText: 'Start the draw'
        });
        if (!ok) return;
        const btn = $('startBtn');
        setBusy(btn, true, 'Drawing names…');
        try {
            await changeRoom((room) => {
                const meta = room.meta || {};
                if (meta.hostUid !== S.uid) return 'Only the host can start the draw.';
                if (meta.status === 'drawn') return null; // already done: never redraw
                if (!meta.expiresAt || meta.expiresAt <= serverNow()) return 'This room has expired.';
                const ids = Object.keys(room.participants || {});
                if (ids.length < MIN_PARTICIPANTS) return 'You need at least ' + MIN_PARTICIPANTS + ' participants to start the draw.';
                const assignments = makeAssignments(ids);
                if (!isValidDraw(ids, assignments)) return 'Something went wrong with the draw. Please try again.';
                room.assignments = assignments;
                meta.status = 'drawn';
                meta.drawnAt = serverNow();
                meta.drawCount = ids.length;
            });
        } catch (err) { toast(errMsg(err), 'error'); }
        finally { setBusy(btn, false); render(); }
    }

    async function onEndRoom() {
        if (S.busy || !S.room) return;
        const drawn = S.room.meta.status === 'drawn';
        const ok = await modal({
            title: 'End this room?',
            text: drawn
                ? 'This deletes the room for everyone. Nobody will be able to see their recipient or wishlist again, so it\u2019s best done after the gift exchange.'
                : 'This deletes the room and its participant list for everyone.',
            okText: 'End room', danger: true
        });
        if (!ok) return;
        S.busy = true; S.endingRoom = true;
        try { await withTimeout(db.ref('rooms/' + S.code).remove(), 15000); forgetRoom(S.code); }
        catch (err) { S.endingRoom = false; toast(errMsg(err), 'error'); }
        finally { S.busy = false; }
    }

    /* ---------------- Reveal ---------------- */
    function revealedKey() { return 'ss_revealed_' + S.code + '_' + S.uid; }

    function myRecipient() {
        const room = S.room || {};
        const people = room.participants || {};
        const rid = (room.assignments || {})[S.uid];
        return rid && people[rid] ? people[rid] : null;
    }

    function resetReveal() {
        $('giftStage').classList.remove('is-open', 'is-shaking');
        $('revTitle').textContent = 'Your Secret Santa recipient is waiting!';
        $('hideBtn').hidden = true;
        $('wishlistBox').hidden = true;
        setError('revealError', '');
        const b = $('revealBtn');
        b.hidden = false; b.disabled = false;
        let seen = false;
        try { seen = localStorage.getItem(revealedKey()) === '1'; } catch (e) { }
        b.textContent = seen ? 'Show My Recipient Again' : 'Reveal My Recipient';
    }

    async function onReveal() {
        if (S.revealing || !S.room) return;
        const recipient = myRecipient();
        if (!recipient) return setError('revealError', 'We couldn\u2019t find your recipient. Please check with the host.');
        S.revealing = true;
        setError('revealError', '');
        const btn = $('revealBtn');
        btn.disabled = true;
        $('recipientName').textContent = recipient.name;
        const stage = $('giftStage');
        stage.classList.remove('is-open');
        void stage.offsetWidth;
        stage.classList.add('is-shaking');
        await wait(900);
        stage.classList.remove('is-shaking');
        stage.classList.add('is-open');
        confetti();
        $('revTitle').textContent = 'Ta-da! 🎉';
        btn.hidden = true;
        btn.disabled = false;
        $('hideBtn').hidden = false;
        await wait(700);
        showWishlist(recipient);
        try { localStorage.setItem(revealedKey(), '1'); } catch (e) { }
        S.revealing = false;
    }

    function showWishlist(recipient) {
        const items = wishlistOf(recipient);
        $('wishTitle').textContent = possessive(recipient.name) + ' wishlist';
        $('wishSub').textContent = items.length
            ? 'Things ' + recipient.name + ' would love to get. Pick any one, or surprise them with something similar.'
            : recipient.name + ' didn\u2019t add a wishlist, so trust your instincts!';
        const list = $('wishView');
        list.replaceChildren(...items.map((it, i) => {
            const li = el('li', 'wish-item');
            const body = el('div', 'wish-item-body');
            body.append(el('div', 'wish-item-name', it.item));
            if (it.link) {
                const a = el('a', 'wish-item-link', 'View on ' + linkLabel(it.link) + ' \u2197');
                a.href = it.link;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                body.append(a);
            } else {
                body.append(el('div', 'wish-item-any', 'No link, so any brand or style works'));
            }
            li.append(el('span', 'wish-num', String(i + 1)), body);
            return li;
        }));
        list.hidden = !items.length;
        $('wishlistBox').hidden = false;
    }

    function hideRecipient() {
        $('giftStage').classList.remove('is-open');
        $('revTitle').textContent = 'Your Secret Santa recipient is waiting!';
        $('hideBtn').hidden = true;
        $('wishlistBox').hidden = true;
        const b = $('revealBtn');
        b.hidden = false;
        b.textContent = 'Show My Recipient Again';
    }

    function onDownload() {
        const room = S.room;
        const me = room && (room.participants || {})[S.uid];
        const recipient = myRecipient();
        if (!me || !recipient) return toast('Couldn\u2019t find your recipient.', 'error');
        try {
            const blob = makeWishlistPdf({ giver: me.name, recipient: recipient.name, eventName: room.meta.eventName, items: wishlistOf(recipient) });
            downloadBlob(blob, 'Secret-Santa-' + fileSafe(recipient.name) + '-wishlist.pdf');
            toast('Wishlist downloaded');
        } catch (e) {
            console.error(e);
            toast('Couldn\u2019t create the PDF. Please try again.', 'error');
        }
    }

    function confetti() {
        if (reduceMotion) return;
        const box = $('confetti');
        const colors = ['#b3302a', '#c9a35b', '#2b6148', '#f1e3c4', '#d0463c'];
        for (let i = 0; i < 46; i++) {
            const p = el('i', 'confetti-bit');
            const ang = Math.random() * Math.PI * 2;
            const dist = 90 + Math.random() * 170;
            p.style.setProperty('--x', (Math.cos(ang) * dist).toFixed(0) + 'px');
            p.style.setProperty('--y', (Math.sin(ang) * dist - 60).toFixed(0) + 'px');
            p.style.setProperty('--r', (Math.random() * 720 - 360).toFixed(0) + 'deg');
            p.style.background = colors[i % colors.length];
            p.style.animationDelay = (Math.random() * 0.15).toFixed(2) + 's';
            if (i % 3 === 0) p.style.borderRadius = '50%';
            box.append(p);
        }
        setTimeout(() => box.replaceChildren(), 1900);
    }

    /* ---------------- Wishlist PDF (built by hand, no libraries) ---------------- */
    function makeWishlistPdf(d) {
        const W = 595.28, H = 841.89, M = 54, CW = W - 2 * M;
        const C = { green: '#0f2a1f', green2: '#1d4a36', cream: '#f8f2e4', gold: '#c9a35b', red: '#b3302a', ink: '#17251e', muted: '#5d6a62', line: '#e7dcc6', blue: '#1a56a8' };
        const ops = [];
        const annots = [];
        const n2 = (v) => v.toFixed(2);
        const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255).toFixed(3)).join(' '); };
        const rect = (x, y, w, h, color) => ops.push(rgb(color) + ' rg ' + n2(x) + ' ' + n2(y) + ' ' + n2(w) + ' ' + n2(h) + ' re f');
        const text = (s, x, y, size, bold, color) => ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf ' + rgb(color) + ' rg ' + n2(x) + ' ' + n2(y) + ' Td (' + pdfEsc(s) + ') Tj ET');
        const fitSize = (s, size, bold, maxW, minSize) => { while (size > minSize && textWidth(s, size, bold) > maxW) size -= 1; return size; };

        const giver = pdfText(d.giver) || 'Secret Santa';
        const recipient = pdfText(d.recipient) || 'your recipient';
        const eventName = pdfText(d.eventName) || 'Secret Santa';
        const items = d.items || [];

        // Header band
        rect(0, H - 128, W, 128, C.green);
        rect(0, H - 132, W, 4, C.gold);
        text('SECRET SANTA', M, H - 52, 10, true, C.gold);
        let size = fitSize(eventName, 26, true, CW, 16);
        text(clip(eventName, CW, size, true), M, H - 90, size, true, C.cream);

        // Greeting
        let y = H - 180;
        text('Hi ' + clip(giver, CW - 30, 14, false) + ',', M, y, 14, false, C.muted);
        y -= 30;
        text('You are the Secret Santa for', M, y, 16, false, C.ink);
        y -= 38;
        size = fitSize(recipient, 32, true, CW, 18);
        text(clip(recipient, CW, size, true), M, y, size, true, C.red);
        y -= 30;
        const intro = items.length
            ? 'Here are the things ' + recipient + ' would love to get from you. Pick anything from this list - and keep it a secret!'
            : recipient + ' did not add a wishlist, so trust your instincts - and keep it a secret!';
        wrapText(intro, CW, 12, false, 3).forEach((line) => { text(line, M, y, 12, false, C.muted); y -= 17; });
        y -= 10;
        rect(M, y, CW, 0.8, C.line);
        y -= 32;

        // Wishlist items
        if (items.length) {
            text(clip(possessivePlain(recipient) + ' wishlist', CW, 15, true), M, y, 15, true, C.green2);
            y -= 28;
        }
        const nx = M + 26, nw = CW - 26;
        for (let i = 0; i < items.length; i++) {
            if (y < 110) { text('...and more on the Secret Santa website.', nx, y, 10, false, C.muted); break; }
            const it = items[i];
            text((i + 1) + '.', M, y, 13, true, C.gold);
            wrapText(pdfText(it.item), nw, 13, true, 2).forEach((line) => { text(line, nx, y, 13, true, C.ink); y -= 18; });
            if (it.link) {
                const label = 'Link: ';
                const lw = textWidth(label, 10, false);
                text(label, nx, y, 10, false, C.muted);
                wrapText(it.link, nw - lw, 10, false, 2).forEach((line) => {
                    const w = Math.min(textWidth(line, 10, false), nw - lw);
                    text(line, nx + lw, y, 10, false, C.blue);
                    rect(nx + lw, y - 1.6, w, 0.6, C.blue);
                    annots.push({ rect: [nx + lw, y - 3, nx + lw + w, y + 10], uri: it.link });
                    y -= 14;
                });
            } else {
                text('No link - any brand or style works.', nx, y, 10, false, C.muted);
                y -= 14;
            }
            y -= 12;
        }

        // Footer
        rect(0, 0, W, 54, C.cream);
        text('Keep it a secret!', M, 30, 11, true, C.red);
        const stamp = 'Downloaded ' + new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        text(pdfText(stamp), W - M - textWidth(stamp, 9, false), 31, 9, false, C.muted);

        return buildPdf(ops.join('\n'), annots);
    }

    function buildPdf(content, annots) {
        const objs = [];
        objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
        objs[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
        const annotRefs = annots.map((_, i) => (7 + i) + ' 0 R').join(' ');
        objs[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R' +
            (annots.length ? ' /Annots [' + annotRefs + ']' : '') + ' >>';
        objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
        objs[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
        objs[6] = '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream';
        annots.forEach((a, i) => {
            objs[7 + i] = '<< /Type /Annot /Subtype /Link /Rect [' + a.rect.map((v) => v.toFixed(2)).join(' ') +
                '] /Border [0 0 0] /A << /S /URI /URI (' + pdfEsc(a.uri) + ') >> >>';
        });
        let pdf = '%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n';
        const offsets = [];
        for (let i = 1; i < objs.length; i++) {
            offsets[i] = pdf.length;
            pdf += i + ' 0 obj\n' + objs[i] + '\nendobj\n';
        }
        const xrefAt = pdf.length;
        pdf += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
        for (let i = 1; i < objs.length; i++) pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
        pdf += 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF';
        const bytes = new Uint8Array(pdf.length);
        for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 255;
        return new Blob([bytes], { type: 'application/pdf' });
    }

    // Keep only characters the built-in PDF fonts can draw.
    function pdfText(s) {
        const map = { '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u201C': '"', '\u201D': '"', '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u20B9': 'Rs.', '\u20AC': 'EUR', '\u2022': '-', '\u00A0': ' ' };
        let out = '';
        for (const ch of String(s || '')) {
            if (map[ch] !== undefined) { out += map[ch]; continue; }
            const code = ch.codePointAt(0);
            if (code < 32 || (code >= 127 && code < 160)) continue;
            if (code <= 255) { out += ch; continue; }
            if (code >= 0x2190) continue; // symbols and emoji: drop
            out += '?';
        }
        return out.replace(/\s+/g, ' ').trim();
    }
    function pdfEsc(s) { return String(s).replace(/[\\()]/g, '\\$&'); }

    // Approximate Helvetica widths (good enough for wrapping).
    function textWidth(s, size, bold) {
        let w = 0;
        for (const ch of String(s)) {
            if (" ilI.,:;|!'jtf()[]".indexOf(ch) !== -1) w += 0.3;
            else if ('mwMW@%'.indexOf(ch) !== -1) w += 0.86;
            else if (ch >= 'A' && ch <= 'Z') w += 0.68;
            else if (ch >= '0' && ch <= '9') w += 0.56;
            else if ('/-=?&'.indexOf(ch) !== -1) w += 0.4;
            else w += 0.54;
        }
        return w * size * (bold ? 1.07 : 1);
    }
    function clip(s, maxW, size, bold, force) {
        if (!force && textWidth(s, size, bold) <= maxW) return s;
        while (s.length > 1 && textWidth(s + '...', size, bold) > maxW) s = s.slice(0, -1);
        return s + '...';
    }
    function breakChars(word, maxW, size, bold) {
        const out = [];
        let cur = '';
        for (const ch of word) {
            if (cur && textWidth(cur + ch, size, bold) > maxW) { out.push(cur); cur = ch; } else cur += ch;
        }
        if (cur) out.push(cur);
        return out;
    }
    function wrapText(s, maxW, size, bold, maxLines) {
        const lines = [];
        let cur = '';
        for (const word of String(s).split(' ')) {
            const attempt = cur ? cur + ' ' + word : word;
            if (textWidth(attempt, size, bold) <= maxW) { cur = attempt; continue; }
            if (cur) lines.push(cur);
            if (textWidth(word, size, bold) <= maxW) cur = word;
            else { const parts = breakChars(word, maxW, size, bold); cur = parts.pop() || ''; lines.push(...parts); }
        }
        if (cur) lines.push(cur);
        if (maxLines && lines.length > maxLines) {
            const kept = lines.slice(0, maxLines);
            kept[maxLines - 1] = clip(kept[maxLines - 1], maxW, size, bold, true);
            return kept;
        }
        return lines;
    }
    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = el('a');
        a.href = url;
        a.download = filename;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    /* ---------------- Helpers ---------------- */
    function randomInt(n) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; }
    function randomCode() { let s = ''; for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]; return s; }
    function userError(msg) { return Object.assign(new Error(msg), { userMessage: msg }); }
    function withTimeout(p, ms) {
        return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);
    }
    function errMsg(e) {
        if (e && e.userMessage) return e.userMessage;
        if (!navigator.onLine) return 'You\u2019re offline. Check your connection and try again.';
        if (e && e.code === 'timeout') return 'Couldn\u2019t reach the server. Check your connection and try again.';
        if (/permission/i.test(String(e && (e.code || e.message)))) return 'This room is locked or no longer available.';
        console.error(e);
        return 'Something went wrong. Please try again.';
    }
    function cleanName(v) {
        return String(v || '').normalize('NFKC').replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
    }
    function nameError(name, room, selfUid) {
        if (!name) return 'Please enter your name.';
        if (name.length > NAME_MAX) return 'Please keep your name to ' + NAME_MAX + ' characters or fewer.';
        const lower = name.toLowerCase();
        const taken = Object.entries((room && room.participants) || {}).find(([id, p]) => id !== selfUid && p && String(p.name).toLowerCase() === lower);
        if (taken) return '\u201C' + taken[1].name + '\u201D has already joined. Try adding your surname or an initial.';
        return '';
    }
    function possessive(name) { return name + (/s$/i.test(name) ? '\u2019' : '\u2019s'); }
    function possessivePlain(name) { return name + (/s$/i.test(name) ? "'" : "'s"); }
    function linkLabel(link) { try { return new URL(link).hostname.replace(/^www\./, ''); } catch (e) { return 'link'; } }
    function fileSafe(s) { return String(s).normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'recipient'; }
    function initial(name) { const c = Array.from(String(name).trim())[0] || '?'; return c.toUpperCase(); }
    function avatarColor(name) {
        const pal = ['#1d4a36', '#b3302a', '#a9843f', '#2b6148', '#8e231e', '#3f5d50', '#7a5a2a'];
        let h = 0;
        for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
        return pal[h % pal.length];
    }
    function relTime(ts) {
        const ms = ts - serverNow();
        const h = Math.floor(ms / 3600000);
        if (h >= 1) return h + ' hour' + (h === 1 ? '' : 's');
        const m = Math.max(1, Math.ceil(ms / 60000));
        return m + ' minute' + (m === 1 ? '' : 's');
    }
    function lastRoom() {
        try {
            const r = JSON.parse(localStorage.getItem(LAST_KEY) || 'null');
            if (r && r.code && Date.now() - r.at < ROOM_TTL_MS) return r;
        } catch (e) { }
        return null;
    }
    function rememberRoom(code, eventName) {
        try {
            const r = lastRoom();
            if (r && r.code === code && r.eventName === eventName) return;
            localStorage.setItem(LAST_KEY, JSON.stringify({ code, eventName, at: r && r.code === code ? r.at : Date.now() }));
        } catch (e) { }
    }
    function forgetRoom(code) { try { const r = lastRoom(); if (r && r.code === code) localStorage.removeItem(LAST_KEY); } catch (e) { } }

    function show(name) {
        document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
        document.body.dataset.view = name;
        if (S.currentView !== name) {
            S.currentView = name;
            window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
        }
    }
    function showMessage(o) {
        $('msgIcon').textContent = o.icon || '🎄';
        $('msgTitle').textContent = o.title || '';
        $('msgText').textContent = o.text || '';
        $('msgNote').hidden = !o.note;
        $('msgNote').textContent = o.note || '';
        setAction($('msgPrimary'), o.primary);
        setAction($('msgSecondary'), o.secondary);
        show('message');
    }
    function setAction(btn, a) {
        if (!a) { btn.hidden = true; btn.onclick = null; return; }
        btn.hidden = false; btn.textContent = a.label; btn.onclick = a.onClick;
    }
    function fatal(icon, title, text, retry) {
        showMessage({ icon, title, text, primary: retry ? { label: 'Try again', onClick: () => location.reload() } : null });
    }
    function setError(id, msg) { $(id).textContent = msg || ''; }
    function setBusy(btn, on, label) {
        S.busy = on;
        if (on) {
            btn.dataset.label = btn.textContent;
            btn.disabled = true;
            btn.replaceChildren(el('span', 'spinner'), document.createTextNode(label || 'Please wait…'));
        } else {
            btn.disabled = false;
            if (btn.dataset.label != null) { btn.textContent = btn.dataset.label; delete btn.dataset.label; }
        }
    }
    function focusSoon(id) {
        if (window.matchMedia && matchMedia('(pointer: fine)').matches) setTimeout(() => { const n = $(id); if (n) n.focus(); }, 80);
    }
    function toast(msg, type) {
        const t = el('div', 'toast' + (type === 'error' ? ' toast-error' : ''), msg);
        $('toasts').append(t);
        requestAnimationFrame(() => t.classList.add('show'));
        setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, type === 'error' ? 5000 : 2600);
    }
    async function copyText(text, msg) {
        let ok = false;
        try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { }
        if (!ok) {
            const ta = el('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
            document.body.append(ta);
            ta.select();
            try { ok = document.execCommand('copy'); } catch (e) { }
            ta.remove();
        }
        toast(ok ? msg : 'Couldn\u2019t copy automatically. Please copy it manually.', ok ? undefined : 'error');
    }

    function modal(o) {
        const m = $('modal');
        if (!m.hidden) return Promise.resolve(o.input ? null : false);
        return new Promise((resolve) => {
            const input = $('modalInput'), err = $('modalError'), ok = $('modalOk'), cancel = $('modalCancel');
            $('modalTitle').textContent = o.title;
            $('modalText').textContent = o.text || '';
            ok.textContent = o.okText || 'OK';
            ok.className = 'btn ' + (o.danger ? 'btn-red' : 'btn-primary');
            err.textContent = '';
            const hasInput = !!o.input;
            input.hidden = !hasInput;
            if (hasInput) {
                input.value = o.input.value || '';
                input.maxLength = o.input.maxLength || 100;
                input.setAttribute('aria-label', o.input.label || '');
            }
            const prev = document.activeElement;
            m.hidden = false;
            setTimeout(() => (hasInput ? input : ok).focus(), 30);
            const done = (val) => {
                m.hidden = true;
                ok.onclick = null; cancel.onclick = null; m.onkeydown = null; $('modalBackdrop').onclick = null;
                if (prev && prev.focus) prev.focus();
                resolve(val);
            };
            const onOk = () => {
                if (!hasInput) return done(true);
                const problem = o.validate ? o.validate(input.value) : '';
                if (problem) { err.textContent = problem; input.focus(); return; }
                done(input.value);
            };
            const onCancel = () => done(hasInput ? null : false);
            ok.onclick = onOk;
            cancel.onclick = onCancel;
            $('modalBackdrop').onclick = onCancel;
            m.onkeydown = (ev) => {
                if (ev.key === 'Escape') onCancel();
                else if (ev.key === 'Enter' && hasInput) { ev.preventDefault(); onOk(); }
            };
        });
    }

    function makeSnow() {
        if (reduceMotion) return;
        const box = $('snow');
        const n = window.innerWidth < 600 ? 18 : 34;
        for (let i = 0; i < n; i++) {
            const f = el('span', 'flake');
            const size = 2 + Math.random() * 4;
            f.style.cssText = 'left:' + (Math.random() * 100).toFixed(2) + '%;width:' + size.toFixed(1) + 'px;height:' + size.toFixed(1) +
                'px;opacity:' + (0.2 + Math.random() * 0.5).toFixed(2) + ';animation-duration:' + (10 + Math.random() * 14).toFixed(1) +
                's;animation-delay:' + (-Math.random() * 24).toFixed(1) + 's;--drift:' + (Math.random() * 80 - 40).toFixed(0) + 'px';
            box.append(f);
        }
    }

    init();
})();
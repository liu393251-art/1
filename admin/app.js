(() => {
  'use strict';

  const cfg = window.FARM_CLOUD_CONFIG || {};
  const ADMIN_EMAIL = String(cfg.adminEmail || '').toLowerCase();
  const SUPABASE_URL = cfg.supabaseUrl || '';
  const SUPABASE_ANON_KEY = cfg.supabaseAnonKey || '';

  const loginView = document.getElementById('loginView');
  const adminView = document.getElementById('adminView');
  const loginMsg = document.getElementById('loginMsg');
  const grantMsg = document.getElementById('grantMsg');
  const playerInfo = document.getElementById('playerInfo');
  const recordList = document.getElementById('recordList');
  const adminUserLabel = document.getElementById('adminUserLabel');
  const confirmModal = document.getElementById('confirmModal');
  const confirmCard = document.getElementById('confirmCard');

  let sb = null;
  let currentUser = null;

  function setMsg(el, text, ok) {
    el.textContent = text || '';
    el.classList.toggle('ok', !!ok);
  }

  function now() {
    return new Date().toISOString();
  }

  function openConfirm(html) {
    confirmCard.innerHTML = html;
    confirmModal.classList.remove('hidden');
  }

  function closeConfirm() {
    confirmModal.classList.add('hidden');
  }

  confirmModal.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeConfirm();
  });

  function showLogin() {
    loginView.classList.remove('hidden');
    adminView.classList.add('hidden');
  }

  function showAdmin() {
    loginView.classList.add('hidden');
    adminView.classList.remove('hidden');
    adminUserLabel.textContent = '当前登录邮箱: ' + currentUser.email;
  }

  function isConfigReady() {
    return SUPABASE_URL && SUPABASE_URL !== 'REPLACE_WITH_YOUR_SUPABASE_URL' && SUPABASE_ANON_KEY && SUPABASE_ANON_KEY !== 'REPLACE_WITH_YOUR_SUPABASE_ANON_KEY';
  }

  function isAdminEmail(email) {
    return String(email || '').toLowerCase() === ADMIN_EMAIL;
  }

  function requireClient() {
    if (!window.supabase || !window.supabase.createClient) {
      throw new Error('Supabase SDK 未加载');
    }
    if (!isConfigReady()) {
      throw new Error('请先在 shared/cloud-config.js 填写 Supabase URL 和 Anon Key');
    }
    if (!sb) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    return sb;
  }

  async function checkSession() {
    const client = requireClient();
    const { data, error } = await client.auth.getSession();
    if (error) {
      setMsg(loginMsg, '会话获取失败: ' + error.message, false);
      showLogin();
      return;
    }

    const user = data?.session?.user || null;
    if (!user) {
      showLogin();
      return;
    }

    if (!isAdminEmail(user.email)) {
      await client.auth.signOut();
      currentUser = null;
      showLogin();
      setMsg(loginMsg, '该邮箱无后台权限', false);
      return;
    }

    currentUser = user;
    showAdmin();
    await refreshRecords();
  }

  async function sendLoginLink() {
    try {
      const client = requireClient();
      const email = (document.getElementById('loginEmail').value.trim() || ADMIN_EMAIL).toLowerCase();
      if (!email) {
        setMsg(loginMsg, '管理员邮箱未配置', false);
        return;
      }
      if (!isAdminEmail(email)) {
        setMsg(loginMsg, '只允许管理员邮箱登录', false);
        return;
      }

      const { error } = await client.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: window.location.href
        }
      });

      if (error) {
        setMsg(loginMsg, '发送失败: ' + error.message, false);
        return;
      }

      setMsg(loginMsg, '登录链接已发送，请去邮箱点击链接后回来点“刷新状态”', true);
    } catch (err) {
      setMsg(loginMsg, String(err.message || err), false);
    }
  }

  async function logout() {
    const client = requireClient();
    await client.auth.signOut();
    currentUser = null;
    showLogin();
    setMsg(loginMsg, '已退出登录', true);
  }

  async function refreshRecords(filterId = '') {
    const client = requireClient();
    const kw = (filterId || '').trim();

    let query = client
      .from('farm_grants')
      .select('id, player_id, coins, jade, reason, created_at, applied, applied_at')
      .order('created_at', { ascending: false })
      .limit(200);

    if (kw) query = query.ilike('player_id', `%${kw}%`);

    const { data, error } = await query;
    if (error) {
      recordList.innerHTML = `<div class="item">加载失败: ${error.message}</div>`;
      return;
    }

    const html = (data || []).map((g) => {
      const status = g.applied ? '已到账' : '待领取';
      return `
        <div class="item">
          <div><b>${g.player_id}</b> | 金币 ${g.coins} | 绿玉 ${g.jade} | ${status}</div>
          <div>${g.reason || '无备注'}</div>
          <div class="muted">发放时间: ${g.created_at}${g.applied_at ? ' | 到账时间: ' + g.applied_at : ''}</div>
        </div>
      `;
    }).join('');

    recordList.innerHTML = html || '<div class="item">暂无记录</div>';
  }

  async function queryPlayer() {
    try {
      const client = requireClient();
      const playerId = document.getElementById('queryPlayerId').value.trim();
      if (!playerId) {
        playerInfo.innerHTML = '<div class="item">请输入玩家ID</div>';
        return;
      }

      const { data: p, error: pe } = await client
        .from('farm_players')
        .select('player_id, auth_uid, email, coins, jade, day, level, progress, updated_at')
        .eq('player_id', playerId)
        .maybeSingle();

      if (pe) {
        playerInfo.innerHTML = `<div class="item">查询失败: ${pe.message}</div>`;
        return;
      }
      if (!p) {
        playerInfo.innerHTML = '<div class="item">未找到该玩家。请先让玩家登录一次游戏。</div>';
        return;
      }

      const { data: gs, error: ge } = await client
        .from('farm_grants')
        .select('created_at, coins, jade, reason, applied, applied_at')
        .eq('player_id', playerId)
        .order('created_at', { ascending: false })
        .limit(50);

      if (ge) {
        playerInfo.innerHTML = `<div class="item">读取发币历史失败: ${ge.message}</div>`;
        return;
      }

      const grantRows = (gs || []).map((g) => `<div class="item">${g.created_at} | 金币${g.coins} 绿玉${g.jade} | ${g.applied ? '已到账' : '待领取'} | ${g.reason || '无备注'}</div>`).join('');

      playerInfo.innerHTML = `
        <div class="item">
          <div><b>玩家ID:</b> ${p.player_id}</div>
          <div><b>绑定邮箱:</b> ${p.email}</div>
          <div><b>金币:</b> ${Math.floor(p.coins || 0)} | <b>绿玉:</b> ${Math.floor(p.jade || 0)}</div>
          <div><b>游戏天数:</b> ${p.day || '-'} | <b>等级:</b> ${p.level || '-'}</div>
          <div><b>进度:</b> 土地 ${p.progress?.land || '-'} / 主线 ${p.progress?.quests || '-'} / 成就 ${p.progress?.ach || '-'}</div>
          <div class="muted">最后同步: ${p.updated_at || '-'}</div>
        </div>
        <div class="item"><b>该玩家历史发币记录</b></div>
        ${grantRows || '<div class="item">暂无记录</div>'}
      `;
    } catch (err) {
      playerInfo.innerHTML = `<div class="item">${String(err.message || err)}</div>`;
    }
  }

  async function createGrant() {
    try {
      const client = requireClient();
      if (!currentUser || !isAdminEmail(currentUser.email)) {
        setMsg(grantMsg, '请先登录管理员账号', false);
        return;
      }

      const playerId = document.getElementById('grantPlayerId').value.trim();
      const coins = Math.max(0, Math.floor(Number(document.getElementById('grantCoins').value || 0)));
      const jade = Math.max(0, Math.floor(Number(document.getElementById('grantJade').value || 0)));
      const reason = document.getElementById('grantReason').value.trim();

      if (!playerId) {
        setMsg(grantMsg, '玩家ID不能为空', false);
        return;
      }
      if (coins <= 0 && jade <= 0) {
        setMsg(grantMsg, '金币或绿玉至少填写一个大于0', false);
        return;
      }

      const { data: p, error: pe } = await client
        .from('farm_players')
        .select('player_id, auth_uid')
        .eq('player_id', playerId)
        .maybeSingle();

      if (pe) {
        setMsg(grantMsg, '查询玩家失败: ' + pe.message, false);
        return;
      }
      if (!p) {
        setMsg(grantMsg, '玩家不存在，请先让玩家登录一次游戏', false);
        return;
      }

      openConfirm(`
        <h3>二次确认</h3>
        <p>确认要发放给玩家 <b>${playerId}</b> 吗？</p>
        <p>金币: <b>${coins}</b> | 绿玉: <b>${jade}</b></p>
        <p>备注: ${reason || '无'}</p>
        <div class="row">
          <button id="confirmGrantBtn">确认发放</button>
          <button id="cancelGrantBtn">取消</button>
        </div>
      `);

      document.getElementById('cancelGrantBtn').onclick = closeConfirm;
      document.getElementById('confirmGrantBtn').onclick = async () => {
        const { error: ie } = await client.from('farm_grants').insert({
          player_id: p.player_id,
          player_auth_uid: p.auth_uid,
          coins,
          jade,
          reason,
          created_by_email: currentUser.email,
          created_at: now(),
          applied: false
        });

        if (ie) {
          setMsg(grantMsg, '发放失败: ' + ie.message, false);
          return;
        }

        closeConfirm();
        setMsg(grantMsg, '发放记录已创建，玩家端会自动到账', true);
        document.getElementById('grantCoins').value = '0';
        document.getElementById('grantJade').value = '0';
        document.getElementById('grantReason').value = '';
        await refreshRecords(document.getElementById('searchId').value.trim());
      };
    } catch (err) {
      setMsg(grantMsg, String(err.message || err), false);
    }
  }

  function bindEvents() {
    document.getElementById('loginEmail').value = ADMIN_EMAIL;
    document.getElementById('sendLinkBtn').addEventListener('click', sendLoginLink);
    document.getElementById('refreshSessionBtn').addEventListener('click', checkSession);
    document.getElementById('logoutBtn').addEventListener('click', logout);
    document.getElementById('grantBtn').addEventListener('click', createGrant);
    document.getElementById('searchBtn').addEventListener('click', () => refreshRecords(document.getElementById('searchId').value.trim()));
    document.getElementById('queryBtn').addEventListener('click', queryPlayer);
  }

  async function boot() {
    bindEvents();
    try {
      const client = requireClient();
      client.auth.onAuthStateChange(async () => {
        await checkSession();
      });
      await checkSession();
    } catch (err) {
      showLogin();
      setMsg(loginMsg, String(err.message || err), false);
    }
  }

  boot();
})();

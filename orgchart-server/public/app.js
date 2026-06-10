const COLORS = [
  '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316',
  '#eab308', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6'
];

const nodeWidth = 200;
const nodeHeight = 62;

let chartData = null;
let svg, chartGroup, treeLayout, zoomBehavior;

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById(id);
  if (el) el.classList.add('active');
}

function setLoadStatus(msg) {
  document.getElementById('load-status').textContent = msg;
}

function showError(title, message) {
  document.getElementById('err-title').textContent = title;
  document.getElementById('err-message').textContent = message;
  showScreen('error-screen');
}

function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return parts[0].slice(0, 2).toUpperCase();
}

function avatarColor(name) {
  if (!name) return COLORS[0];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return COLORS[Math.abs(hash) % COLORS.length];
}

function truncate(str, max) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max - 1) + '\u2026' : str;
}

function escHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function diagonal(s, t) {
  const hx = (s.x + t.x) / 2;
  return `M${s.x},${s.y}C${hx},${s.y} ${hx},${t.y} ${t.x},${t.y}`;
}

function toggleChildren(d) {
  if (d.children) { d._children = d.children; d.children = null; }
  else if (d._children) { d.children = d._children; d._children = null; }
}

function showTooltip(event, d) {
  const data = d.data;
  if (data.id === '__root__') return;
  const tt = document.getElementById('tooltip');
  tt.innerHTML = `
    <div style="display:flex;gap:12px;align-items:start">
      <img class="tt-photo" src="/api/photo/${data.id}" alt=""
        style="width:48px;height:48px;border-radius:50%;object-fit:cover;flex-shrink:0"
        onerror="this.style.display='none'">
      <div>
        <div class="tt-name">${escHtml(data.name)}</div>
        ${data.jobTitle ? `<div class="tt-title">${escHtml(data.jobTitle)}</div>` : ''}
        ${data.department ? `<div class="tt-dept">${escHtml(data.department)}</div>` : ''}
        ${data.email ? `<div class="tt-email">${escHtml(data.email)}</div>` : ''}
      </div>
    </div>
  `;
  tt.style.display = 'block';
  const rect = document.getElementById('chart-container').getBoundingClientRect();
  let x = event.clientX + 12, y = event.clientY - 10;
  const tw = tt.offsetWidth, th = tt.offsetHeight;
  if (x + tw > rect.right) x = event.clientX - tw - 12;
  if (y + th > rect.bottom) y = rect.bottom - th - 8;
  if (y < rect.top) y = rect.top + 8;
  tt.style.left = x + 'px';
  tt.style.top = y + 'px';
}

function hideTooltip() {
  document.getElementById('tooltip').style.display = 'none';
}

function initChart() {
  svg = d3.select('#chart-svg');
  chartGroup = svg.append('g');

  treeLayout = d3.tree()
    .nodeSize([nodeWidth + 50, nodeHeight + 80])
    .separation((a, b) => (a.parent === b.parent ? 1.2 : 1.5));

  zoomBehavior = d3.zoom()
    .scaleExtent([0.15, 3])
    .on('zoom', (event) => { chartGroup.attr('transform', event.transform); });

  svg.call(zoomBehavior);
  window.addEventListener('resize', () => { if (chartData) centerChart(chartData); });
}

function centerChart(root) {
  const container = document.getElementById('chart-container');
  const width = container.clientWidth, height = container.clientHeight;
  svg.attr('width', width).attr('height', height);
  if (!root) return;

  const treeRoot = d3.hierarchy(root);
  treeLayout(treeRoot);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  treeRoot.each(d => {
    if (d.x < x0) x0 = d.x;
    if (d.x > x1) x1 = d.x;
    if (d.y < y0) y0 = d.y;
    if (d.y > y1) y1 = d.y;
  });

  const treeWidth = x1 - x0 + nodeWidth + 80;
  const treeHeight = y1 - y0 + nodeHeight + 50;
  const scale = Math.min(width / treeWidth, height / treeHeight, 1.2);
  const tx = (width - treeWidth * scale) / 2 - x0 * scale + (nodeWidth / 2 + 20);
  const ty = (height - treeHeight * scale) / 2 - y0 * scale + 40;

  svg.transition().duration(500)
    .call(zoomBehavior.transform, d3.zoomIdentity.translate(tx, ty).scale(scale));
}

function renderChart(root) {
  if (!root) return;
  const container = document.getElementById('chart-container');
  const width = container.clientWidth, height = container.clientHeight;
  svg.attr('width', width).attr('height', height);

  const treeRoot = d3.hierarchy(root);
  treeLayout(treeRoot);
  const g = chartGroup;
  g.selectAll('*').remove();

  const linkGroup = g.append('g');
  const nodeGroup = g.append('g');

  treeRoot.each(d => { d.x0 = d.x; d.y0 = d.y; });

  function update(source) {
    treeLayout(source);

    const links = linkGroup.selectAll('path.link')
      .data(source.links(), d => d.target.data.id);

    links.enter().append('path')
      .attr('class', 'link')
      .attr('d', d => {
        const o = { x: source.x0, y: source.y0 };
        return diagonal(o, o);
      })
      .merge(links)
      .transition().duration(400)
      .attr('d', d => diagonal(d.source, d.target));

    links.exit().transition().duration(400)
      .attr('d', d => {
        const o = { x: source.x, y: source.y };
        return diagonal(o, o);
      })
      .remove();

    const nodes = nodeGroup.selectAll('g.node')
      .data(source.descendants(), d => d.data.id);

    const nodeEnter = nodes.enter().append('g')
      .attr('class', 'node')
      .attr('transform', d => `translate(${source.x0},${source.y0})`)
      .on('click', (event, d) => {
        event.stopPropagation();
        if (d.data.id === '__root__') return;
        toggleChildren(d);
        update(source);
      })
      .on('mouseenter', showTooltip)
      .on('mouseleave', hideTooltip);

    nodeEnter.append('rect')
      .attr('class', 'node-bg')
      .attr('x', -nodeWidth / 2).attr('y', -nodeHeight / 2)
      .attr('width', nodeWidth).attr('height', nodeHeight)
      .attr('rx', 10).attr('ry', 10);

    nodeEnter.append('circle')
      .attr('class', 'node-avatar')
      .attr('r', 17).attr('cx', -nodeWidth / 2 + 24).attr('cy', 0)
      .attr('fill', d => avatarColor(d.data.name));

    nodeEnter.append('text')
      .attr('class', 'node-avatar-text')
      .attr('x', -nodeWidth / 2 + 24).attr('y', 0)
      .text(d => getInitials(d.data.name));

    nodeEnter.append('foreignObject')
      .attr('x', -nodeWidth / 2 + 7).attr('y', -17)
      .attr('width', 34).attr('height', 34)
      .html(d => `<img src="/api/photo/${d.data.id}" 
        style="width:34px;height:34px;border-radius:50%;object-fit:cover;display:block"
        onerror="this.style.display='none'">`);

    nodeEnter.append('text')
      .attr('class', 'node-text-name')
      .attr('x', -nodeWidth / 2 + 50).attr('y', -8)
      .text(d => truncate(d.data.name, 18));

    nodeEnter.append('text')
      .attr('class', 'node-text-title')
      .attr('x', -nodeWidth / 2 + 50).attr('y', 12)
      .text(d => truncate(d.data.jobTitle || (d.data.department || ''), 22));

    nodeEnter.append('circle')
      .attr('class', 'expand-icon-bg')
      .attr('r', 9).attr('cx', nodeWidth / 2 - 14).attr('cy', 0)
      .style('display', d => (d.children || d._children) ? null : 'none');

    nodeEnter.append('text')
      .attr('class', 'expand-icon')
      .attr('x', nodeWidth / 2 - 14).attr('y', 0)
      .text(d => d._children ? '+' : '\u2212')
      .style('display', d => (d.children || d._children) ? null : 'none');

    nodeEnter.merge(nodes)
      .transition().duration(400)
      .attr('transform', d => `translate(${d.x},${d.y})`);

    nodeEnter.merge(nodes).select('rect.node-bg')
      .attr('class', d => 'node-bg' + (d._children ? ' node-bg-collapsed' : ''));

    nodes.exit().transition().duration(400)
      .attr('transform', d => `translate(${source.x},${source.y})`)
      .remove();

    source.each(d => { d.x0 = d.x; d.y0 = d.y; });
    centerChart(source);
  }

  update(treeRoot);
}

function filterChart(query) {
  const q = query.toLowerCase().trim();
  const g = chartGroup;
  if (!g) return;

  g.selectAll('g.node').each(function(d) {
    const el = d3.select(this);
    const data = d.data;
    if (!q) { el.style('opacity', 1).style('pointer-events', 'auto'); return; }
    const match = (data.name + ' ' + data.jobTitle + ' ' + data.department + ' ' + data.email)
      .toLowerCase().includes(q);
    el.style('opacity', match ? 1 : 0.15);
    el.style('pointer-events', match ? 'auto' : 'none');
  });

  let visible = 0;
  g.selectAll('g.node').each(function(d) { if (d3.select(this).style('opacity') == 1) visible++; });
  document.getElementById('empty-msg').style.display = (q && visible === 0) ? 'block' : 'none';
}

function zoomIn() { svg.transition().duration(200).call(zoomBehavior.scaleBy, 1.3); }
function zoomOut() { svg.transition().duration(200).call(zoomBehavior.scaleBy, 0.7); }
function resetZoom() { if (chartData) centerChart(chartData); }

async function loadOrgData() {
  showScreen('loading-screen');
  setLoadStatus('Fetching organization data…');

  try {
    const res = await fetch('/api/orgchart');
    if (!res.ok) {
      if (res.status === 401) {
        showError('Session Expired', 'Please sign in again.');
        return;
      }
      const err = await res.json().catch(() => ({}));
      showError('Failed to Load', err.error || `Server returned ${res.status}`);
      return;
    }

    const data = await res.json();
    chartData = data;

    document.getElementById('count-badge').textContent =
      countNodes(data) + ' people';

    setLoadStatus('Rendering chart…');
    showScreen('app');
    if (!svg) initChart();
    renderChart(chartData);
  } catch (e) {
    showError('Network Error', e.message || 'Could not reach the server.');
  }
}

function countNodes(root) {
  let count = 1;
  if (root.children) for (const c of root.children) count += countNodes(c);
  return count;
}

async function init() {
  try {
    const res = await fetch('/api/me');
    const data = await res.json();
    if (data.authenticated) {
      document.getElementById('user-info').textContent = data.name || data.username;
      await loadOrgData();
    }
  } catch (e) {
    showError('Connection Error', 'Cannot reach the server. Make sure the server is running.');
  }
}

init();

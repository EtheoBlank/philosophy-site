/* graph.js — 力导向网络图谱 (纯 SVG，无外部依赖) */
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const REPULSION = 9000;     // 节点间斥力
  const SPRING_K = 0.04;      // 弹簧刚度
  const SPRING_LEN = 160;     // 弹簧自然长度
  const GRAVITY = 0.010;      // 中心引力
  const DAMPING = 0.78;       // 阻尼
  const MAX_V = 30;
  const ALPHA_MIN = 0.05;

  // School colors map (must match CSS)
  const SCHOOL_COLORS = {
    "greek-nature": "#4A90E2",
    "athens": "#F5A623",
    "hellenism": "#BD10E0",
    "medieval": "#9013FE",
    "rationalism": "#7ED321",
    "empiricism": "#50E3C2",
    "german": "#D0021B",
    "romantic": "#F8E71C",
    "marx": "#B22222",
    "phenom": "#FF6B6B",
    "analytic": "#417505",
    "modern": "#8B572A"
  };

  let svg, viewport, linkLayer, nodeLayer, labelLayer;
  let nodes = [];
  let edges = [];
  let nodeIndex = {};  // id → node ref for O(1) edge lookup
  let selectedId = null;
  let width = 0, height = 0;
  let zoom = 1, panX = 0, panY = 0;
  let showLabels = true;
  let physicsRunning = true;
  let alpha = 0.05;
  let callbacks = { onSelect: null };
  let philosophers = [];
  let dragNode = null;
  let panState = null;
  let transformOrigin = { x: 0, y: 0 };
  let tooltip = null;
  let domCache = { linkEls: [], nodeGroups: [], labelEls: [] };

  function el(name, attrs) {
    const e = document.createElementNS(NS, name);
    if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }

  function clearChildren(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function buildGraphData(philList, relationsArr) {
    philosophers = philList;
    // Group nodes by schoolId; the school defines which "spoke" of the layout the
    // philosopher sits on. Within each school we spread nodes on an arc.
    //
    // The 12 schools are placed in roughly chronological-philosophical order so the
    // resulting layout reads left-to-right like a timeline of Western thought.
    const SCHOOL_LAYOUT = [
      "greek-nature",   // far left  — Thales / Heraclitus / Democritus
      "athens",        // center    — Socrates / Plato / Aristotle  (hub)
      "hellenism",      //           — Epicurus / Plotinus
      "medieval",       //           — Augustine / Aquinas / Ockham
      "rationalism",    //           — Descartes / Spinoza / Leibniz
      "empiricism",     //           — Locke / Hume
      "german",         //           — Kant / Hegel
      "marx",          //           — Marx
      "romantic",       //           — Schopenhauer / Kierkegaard / Nietzsche
      "phenom",         //           — Husserl / Heidegger / Sartre
      "analytic",       //           — Wittgenstein / Russell
      "modern"          // far right — Rawls
    ];
    // Schools sitting near the center get a longer reach; edge schools are compact.
    const SCHOOL_SPREAD = {
      "greek-nature": 70,
      "athens":      180,  // hub — biggest spread
      "hellenism":   80,
      "medieval":   120,
      "rationalism":100,
      "empiricism": 100,
      "german":     160,
      "marx":       140,
      "romantic":   120,
      "phenom":     130,
      "analytic":    90,
      "modern":      60
    };
    const RING_BASE = 420;   // outer ring for the spread
    const RING_STEP = 140;   // distance between co-school rings
    const MAX_RING = 2;      // at most 3 co-school rings (0,1,2)

    // Group philosophers by school, preserving original order inside each group
    const groups = new Map();
    philList.forEach(p => {
      if (!groups.has(p.schoolId)) groups.set(p.schoolId, []);
      groups.get(p.schoolId).push(p);
    });

    nodes = [];
    SCHOOL_LAYOUT.forEach((schoolId, schoolIdx) => {
      const group = groups.get(schoolId) || [];
      const baseAngle = (schoolIdx / SCHOOL_LAYOUT.length) * 2 * Math.PI - Math.PI / 2;
      const spread = SCHOOL_SPREAD[schoolId] || 80;
      group.forEach((p, i) => {
        const ring = Math.min(i, MAX_RING);
        const ringRadius = RING_BASE + ring * RING_STEP;
        // Within-school arc: spread siblings around baseAngle
        const slotCount = group.length > 1 ? group.length : 1;
        const inGroupOffset = (i - (slotCount - 1) / 2) * (spread / Math.max(1, slotCount - 1));
        const angle = baseAngle + (inGroupOffset / ringRadius);
        nodes.push({
          id: p.id,
          name: p.name,
          schoolId: p.schoolId,
          color: SCHOOL_COLORS[p.schoolId] || "#888",
          radius: 20,
          x: Math.cos(angle) * ringRadius,
          y: Math.sin(angle) * ringRadius,
          vx: 0, vy: 0,
          fixed: false
        });
      });
    });

    const nodeIds = new Set(nodes.map(n => n.id));
    const seen = new Set();
    edges = [];
    // Build id → node map for O(1) edge lookup in render()
    nodeIndex = {};
    for (const n of nodes) nodeIndex[n.id] = n;
    for (const rel of relationsArr) {
      if (!nodeIds.has(rel.source) || !nodeIds.has(rel.target)) continue;
      const key = [rel.source, rel.target].sort().join("|") + ":" + rel.type;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        source: rel.source,
        target: rel.target,
        type: rel.type,
        label: rel.label || null
      });
    }
  }

  function simulate() {
    if (!physicsRunning || alpha < ALPHA_MIN) return;
    const N = nodes.length;

    // Repulsion (O(n²) - fine for n=28-50)
    for (let i = 0; i < N; i++) {
      const ni = nodes[i];
      for (let j = i + 1; j < N; j++) {
        const nj = nodes[j];
        const dx = nj.x - ni.x;
        const dy = nj.y - ni.y;
        const d2 = dx * dx + dy * dy + 0.5;
        const d = Math.sqrt(d2);
        const f = REPULSION / d2;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        ni.vx -= fx; ni.vy -= fy;
        nj.vx += fx; nj.vy += fy;
      }
    }

    // Spring
    for (const e of edges) {
      const s = nodeIndex[e.source];
      const t = nodeIndex[e.target];
      if (!s || !t) continue;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const d = Math.sqrt(dx * dx + dy * dy) + 0.01;
      const f = (d - SPRING_LEN) * SPRING_K;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      s.vx += fx; s.vy += fy;
      t.vx -= fx; t.vy -= fy;
    }

    // Center gravity
    for (const n of nodes) {
      n.vx += (transformOrigin.x - n.x) * GRAVITY;
      n.vy += (transformOrigin.y - n.y) * GRAVITY;
    }

    // Integrate
    for (const n of nodes) {
      if (n.fixed) { n.vx = 0; n.vy = 0; continue; }
      n.vx *= DAMPING; n.vy *= DAMPING;
      if (n.vx > MAX_V) n.vx = MAX_V;
      if (n.vx < -MAX_V) n.vx = -MAX_V;
      if (n.vy > MAX_V) n.vy = MAX_V;
      if (n.vy < -MAX_V) n.vy = -MAX_V;
      n.x += n.vx;
      n.y += n.vy;
    }
    alpha *= 0.992;
  }

  function render() {
    // Update link positions (use cached element refs to avoid querySelectorAll per frame)
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const s = nodeIndex[e.source];
      const t = nodeIndex[e.target];
      if (!s || !t) continue;
      const ln = domCache.linkEls[i];
      if (!ln) continue;
      ln.setAttribute("x1", s.x);
      ln.setAttribute("y1", s.y);
      ln.setAttribute("x2", t.x);
      ln.setAttribute("y2", t.y);
    }

    // Update node positions
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const g = domCache.nodeGroups[i];
      if (!g) continue;
      g.setAttribute("transform", `translate(${n.x}, ${n.y})`);
    }

    // Update label positions (drawn separately for z-order)
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const tx = domCache.labelEls[i];
      if (!tx) continue;
      tx.setAttribute("x", n.x);
      tx.setAttribute("y", n.y + n.radius + 13);
    }
  }

  function tick() {
    // Stop the rAF chain when physics has cooled and no node is being dragged.
    // This avoids idle CPU usage and lets the page hit 60fps when actually animating.
    const hasActiveDrag = dragNode !== null;
    if (alpha < ALPHA_MIN && !hasActiveDrag) return;
    simulate();
    render();
    requestAnimationFrame(tick);
  }

  function applyTransform() {
    viewport.setAttribute(
      "transform",
      `translate(${panX}, ${panY}) scale(${zoom})`
    );
  }

  function zoomBy(factor, cx, cy) {
    const newZoom = Math.max(0.2, Math.min(3.5, zoom * factor));
    const ratio = newZoom / zoom;
    if (cx === undefined) cx = width / 2;
    if (cy === undefined) cy = height / 2;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    zoom = newZoom;
    applyTransform();
  }

  function fit() {
    if (nodes.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x > maxX) maxX = n.x;
      if (n.y > maxY) maxY = n.y;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const w = maxX - minX + 200;
    const h = maxY - minY + 200;
    const scaleX = width / w;
    const scaleY = height / h;
    zoom = Math.min(scaleX, scaleY, 1.4);
    panX = width / 2 - cx * zoom;
    panY = height / 2 - cy * zoom;
    transformOrigin = { x: cx, y: cy };
    applyTransform();
  }

  function recenter() {
    // Reset positions to circle and restart simulation
    const N = nodes.length;
    const R = 500;
    nodes.forEach((n, i) => {
      const angle = (i / N) * Math.PI * 2;
      n.x = Math.cos(angle) * R;
      n.y = Math.sin(angle) * R;
      n.vx = 0; n.vy = 0; n.fixed = false;
    });
    alpha = 1;
    physicsRunning = true;
    requestAnimationFrame(tick);
    setTimeout(fit, 600);
  }

  function buildDOM() {
    clearChildren(svg);
    viewport = el("g", { class: "viewport" });
    const defs = el("defs");
    viewport.appendChild(defs);
    linkLayer = el("g", { class: "link-layer" });
    nodeLayer = el("g", { class: "node-layer" });
    labelLayer = el("g", { class: "label-layer" });
    viewport.appendChild(linkLayer);
    viewport.appendChild(nodeLayer);
    viewport.appendChild(labelLayer);
    svg.appendChild(viewport);

    // Reset cached element refs (re-init safe)
    domCache.linkEls = [];
    domCache.nodeGroups = [];
    domCache.labelEls = [];

    // Create links
    edges.forEach((e, i) => {
      const ln = el("line", { class: `link ${e.type}`, "data-source": e.source, "data-target": e.target });
      linkLayer.appendChild(ln);
      domCache.linkEls[i] = ln;
    });

    // Create nodes (with portrait image)
    nodes.forEach((n, i) => {
      const g = el("g", { class: "node-group", "data-id": n.id });
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "button");
      const labelName = (n.name && (n.name.zh || n.name.en)) || n.id;
      g.setAttribute("aria-label", labelName);

      // Clip path for circular portrait
      const clipId = `clip-${n.id}`;
      const cp = el("clipPath", { id: clipId });
      cp.appendChild(el("circle", { cx: 0, cy: 0, r: n.radius - 3 }));
      defs.appendChild(cp);

      // Portrait image (clipped to circle)
      const img = el("image", {
        href: `images/portraits/${n.id}.svg`,
        x: -(n.radius - 3),
        y: -(n.radius - 3),
        width: (n.radius - 3) * 2,
        height: (n.radius - 3) * 2,
        "clip-path": `url(#${clipId})`,
        preserveAspectRatio: "xMidYMid meet"
      });
      img.addEventListener("error", () => {
        // D.4: 头像降级为学派色填充圆 + 名字首字
        img.remove();
        const fb = el("circle", {
          cx: 0, cy: 0,
          r: n.radius - 3,
          fill: n.color,
          opacity: 0.4
        });
        const initial = el("text", {
          "text-anchor": "middle",
          "dominant-baseline": "central",
          fill: "#fff",
          "font-size": "14",
          "font-weight": "700",
          "font-family": "Georgia, serif"
        });
        initial.textContent = (n.name.zh || n.name.en || "·")[0];
        ring.parentNode.insertBefore(fb, ring);
        ring.parentNode.insertBefore(initial, ring.nextSibling);
      });
      g.appendChild(img);

      // Outer ring (school color)
      const ring = el("circle", {
        r: n.radius,
        fill: "none",
        stroke: n.color,
        "stroke-width": 2.5,
        opacity: 0.9
      });
      g.appendChild(ring);

      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        // Skip onSelect if this gesture was actually a drag (5px+ movement).
        if (n._dragHappened) { n._dragHappened = false; return; }
        if (callbacks.onSelect) callbacks.onSelect(n.id);
      });
      g.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          if (callbacks.onSelect) callbacks.onSelect(n.id);
        }
        // F.1 方向键导航：按角度找最近节点
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) {
          ev.preventDefault();
          const cur = nodes.findIndex(n => n.id === selectedId);
          if (cur < 0) { if (nodes[0]) { selectNode(nodes[0].id); nodeGroup.focus(); } return; }
          const current = nodes[cur];
          let best = null, bestScore = Infinity;
          nodes.forEach((n, i) => {
            if (i === cur) return;
            const dx = n.x - current.x, dy = n.y - current.y;
            let score = Infinity;
            if (ev.key === "ArrowRight") score = dx > 0 ? Math.abs(dy) + dx * 0.1 : Infinity;
            if (ev.key === "ArrowLeft") score = dx < 0 ? Math.abs(dy) - dx * 0.1 : Infinity;
            if (ev.key === "ArrowDown") score = dy > 0 ? Math.abs(dx) + dy * 0.1 : Infinity;
            if (ev.key === "ArrowUp") score = dy < 0 ? Math.abs(dx) - dy * 0.1 : Infinity;
            if (score < bestScore) { bestScore = score; best = n; }
          });
          if (best) { selectNode(best.id); nodeGroup.focus(); }
        }
      });
      g.addEventListener("mouseenter", (ev) => showTooltip(n, ev));
      g.addEventListener("mousemove", (ev) => moveTooltip(ev));
      g.addEventListener("mouseleave", hideTooltip);

      g.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        n._dragHappened = false;       // reset flag at gesture start
        dragNode = n;
        n.fixed = true;
        // Wake the rAF chain if it has cooled down
        if (alpha < ALPHA_MIN) {
          alpha = Math.max(alpha, 0.4);
          requestAnimationFrame(tick);
        }
        startDrag(ev);
      });

      nodeLayer.appendChild(g);
      domCache.nodeGroups[i] = g;
    });

    // Labels
    nodes.forEach((n, i) => {
      const tx = el("text", {
        class: "node-text",
        "data-id": n.id
      });
      tx.textContent = n.name.zh || n.name;
      labelLayer.appendChild(tx);
      domCache.labelEls[i] = tx;
    });

    applyTransform();
  }

  function screenToWorld(sx, sy) {
    return {
      x: (sx - panX) / zoom,
      y: (sy - panY) / zoom
    };
  }

  function startDrag(ev) {
    const startX = ev.clientX, startY = ev.clientY;
    const nodeStart = { x: dragNode.x, y: dragNode.y };
    const targetNode = dragNode;
    const onMove = (e) => {
      const dx = (e.clientX - startX) / zoom;
      const dy = (e.clientY - startY) / zoom;
      // Track whether this gesture became a real drag (5px threshold in world coords).
      // If so, suppress the subsequent click → onSelect so drag isn't mistaken for select.
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
        targetNode._dragHappened = true;
      }
      targetNode.x = nodeStart.x + dx;
      targetNode.y = nodeStart.y + dy;
      targetNode.vx = 0; targetNode.vy = 0;
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      if (dragNode) {
        setTimeout(() => { if (dragNode) dragNode.fixed = false; }, 200);
      }
      dragNode = null;
      alpha = Math.max(alpha, 0.3);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  function startPan(ev) {
    if (ev.target.closest(".node-group")) return;
    if (ev.target.closest(".graph-toolbar")) return;
    if (ev.target.closest(".graph-legend")) return;
    panState = { startX: ev.clientX, startY: ev.clientY, panStartX: panX, panStartY: panY };
    svg.style.cursor = "grabbing";
    const onMove = (e) => {
      panX = panState.panStartX + (e.clientX - panState.startX);
      panY = panState.panStartY + (e.clientY - panState.startY);
      applyTransform();
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      panState = null;
      svg.style.cursor = "grab";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  function showTooltip(n, ev) {
    if (!tooltip) tooltip = document.getElementById("tooltip");
    const lang = window.GD.i18n.getLang();
    const phil = philosophers.find(p => p.id === n.id);
    if (!phil) return;
    const name = (phil.name[lang] || phil.name.zh);
    const era = (phil.era[lang] || phil.era.zh);
    tooltip.innerHTML = `<strong>${name}</strong><div class="tip-era">${era}</div>`;
    tooltip.classList.add("visible");
    moveTooltip(ev);
  }
  function moveTooltip(ev) {
    if (!tooltip) return;
    tooltip.style.left = (ev.clientX + 12) + "px";
    tooltip.style.top = (ev.clientY + 12) + "px";
  }
  function hideTooltip() {
    if (tooltip) tooltip.classList.remove("visible");
  }

  function highlight(id) {
    selectedId = id;
    const related = new Set([id]);
    edges.forEach((e) => {
      if (e.source === id) related.add(e.target);
      if (e.target === id) related.add(e.source);
    });
    domCache.nodeGroups.forEach((g, i) => {
      const nid = nodes[i].id;
      const isSelected = nid === id;
      const isRelated = related.has(nid);
      g.classList.toggle("selected", isSelected);
      g.classList.toggle("dimmed", !isRelated && id !== null);
    });
    domCache.linkEls.forEach((ln, i) => {
      const e = edges[i];
      const connected = (e.source === id || e.target === id);
      ln.classList.toggle("dimmed", !connected && id !== null);
      ln.classList.toggle("highlighted", connected && id !== null);
    });
    domCache.labelEls.forEach((tx, i) => {
      const nid = nodes[i].id;
      tx.style.opacity = (!related.has(nid) && id !== null) ? 0.25 : 1;
    });
  }

  function clearHighlight() {
    selectedId = null;
    domCache.nodeGroups.forEach((g) => {
      g.classList.remove("selected", "dimmed");
    });
    domCache.linkEls.forEach((ln) => { ln.classList.remove("dimmed"); ln.classList.remove("highlighted"); });
    domCache.labelEls.forEach((tx) => tx.style.opacity = 1);
  }

  function updateLabelText() {
    const lang = window.GD.i18n.getLang();
    domCache.labelEls.forEach((tx, i) => {
      const n = nodes[i];
      if (!n) return;
      tx.textContent = (n.name[lang] || n.name.zh || n.name);
    });
  }

  function setLabelsVisible(v) {
    showLabels = v;
    labelLayer.style.display = v ? "" : "none";
  }

  function togglePhysics() {
    physicsRunning = !physicsRunning;
    if (physicsRunning) {
      alpha = Math.max(alpha, 0.3);
      requestAnimationFrame(tick);
    }
    return physicsRunning;
  }

  // flyTo(id): smoothly pan + zoom to a given node over 800ms cubic ease-out.
  // Never zooms out below current zoom (Math.max with current zoom).
  function flyTo(id) {
    const n = nodeIndex[id];
    if (!n) return false;
    const startPanX = panX, startPanY = panY, startZoom = zoom;
    const targetZoom = Math.max(zoom, 1.0);
    const targetPanX = width / 2 - n.x * targetZoom;
    const targetPanY = height / 2 - n.y * targetZoom;
    const duration = 800;
    const startTime = performance.now();
    function step(now) {
      const elapsed = now - startTime;
      const t = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);   // cubic ease-out
      panX = startPanX + (targetPanX - startPanX) * eased;
      panY = startPanY + (targetPanY - startPanY) * eased;
      zoom = startZoom + (targetZoom - startZoom) * eased;
      applyTransform();
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
    return true;
  }

  function init(containerId, philList, relationsArr, cbs) {
    svg = document.getElementById(containerId);
    if (!svg) return;
    callbacks = cbs || {};
    buildGraphData(philList, relationsArr);
    buildDOM();
    resize();
    // Render once synchronously to set initial transforms (otherwise tick never sets them
    // and all nodes stack at the SVG origin).
    render();
    fit();

    window.addEventListener("resize", resize);
    svg.addEventListener("mousedown", startPan);
    svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, cx, cy);
    }, { passive: false });

    // ===== Touch support (mobile) =====
    let touchState = null;
    function touchClientX(t) { return t.clientX; }
    function touchClientY(t) { return t.clientY; }
    svg.addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) {
        const t = e.touches[0];
        const sx = touchClientX(t), sy = touchClientY(t);
        const hit = findNodeAtScreen(sx, sy);
        if (hit) {
          e.preventDefault();
          touchState = { type: "drag", node: hit, lastX: sx, lastY: sy, moved: false };
          hit.fixed = true;
        } else {
          touchState = { type: "pan", lastX: sx, lastY: sy, panStartX: panX, panStartY: panY };
        }
      } else if (e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0], t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;
        touchState = { type: "pinch", startDist: dist, startZoom: zoom, midX, midY, panStartX: panX, panStartY: panY };
      }
    }, { passive: false });
    svg.addEventListener("touchmove", (e) => {
      if (!touchState) return;
      e.preventDefault();
      if (touchState.type === "drag" && e.touches.length === 1) {
        const t = e.touches[0];
        const dx = (touchClientX(t) - touchState.lastX) / zoom;
        const dy = (touchClientY(t) - touchState.lastY) / zoom;
        if (Math.abs(touchClientX(t) - touchState.lastX) > 4 || Math.abs(touchClientY(t) - touchState.lastY) > 4) touchState.moved = true;
        touchState.node.x += dx;
        touchState.node.y += dy;
        touchState.node.vx = 0;
        touchState.node.vy = 0;
        touchState.lastX = touchClientX(t);
        touchState.lastY = touchClientY(t);
        render();
      } else if (touchState.type === "pan" && e.touches.length === 1) {
        const t = e.touches[0];
        panX = touchState.panStartX + (touchClientX(t) - touchState.lastX);
        panY = touchState.panStartY + (touchClientY(t) - touchState.lastY);
        applyTransform();
      } else if (touchState.type === "pinch" && e.touches.length === 2) {
        const t1 = e.touches[0], t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const scale = dist / touchState.startDist;
        const newZoom = Math.max(0.2, Math.min(3.5, touchState.startZoom * scale));
        const rect = svg.getBoundingClientRect();
        const cx = touchState.midX - rect.left;
        const cy = touchState.midY - rect.top;
        const ratio = newZoom / zoom;
        panX = cx - (cx - panX) * ratio;
        panY = cy - (cy - panY) * ratio;
        zoom = newZoom;
        applyTransform();
      }
    }, { passive: false });
    svg.addEventListener("touchend", () => {
      if (!touchState) return;
      if (touchState.type === "drag") {
        touchState.node.fixed = false;
        if (!touchState.moved) {
          const hit = touchState.node;
          if (callbacks.onSelect) callbacks.onSelect(hit.id);
        }
        if (alpha < 0.3) { alpha = 0.3; if (!rafId) tick(); }
      }
      touchState = null;
    });
    svg.addEventListener("touchcancel", () => {
      if (touchState && touchState.type === "drag") touchState.node.fixed = false;
      touchState = null;
    });
  }

  function findNodeAtScreen(cx, cy) {
    const rect = svg.getBoundingClientRect();
    const wx = (cx - rect.left - rect.width / 2) / zoom + transformOrigin.x;
    const wy = (cy - rect.top - rect.height / 2) / zoom + transformOrigin.y;
    for (const n of nodes) {
      const dx = wx - n.x, dy = wy - n.y;
      if (dx * dx + dy * dy < 28 * 28) return n;
    }
    return null;
  }

  function resize() {
    if (!svg) return;
    const rect = svg.parentElement.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
  }

  // Build legend (school colors)
  function buildLegend(containerId, schoolIds) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = "";
    const lang = window.GD.i18n.getLang();
    const seen = new Set();
    schoolIds.forEach((sid) => {
      if (seen.has(sid)) return;
      seen.add(sid);
      const color = SCHOOL_COLORS[sid] || "#888";
      const name = (window.GD.i18n.t(`schools.${sid}`) || sid);
      const item = document.createElement("div");
      item.className = "legend-item";
      item.dataset.school = sid;
      item.style.cursor = "pointer";
      item.innerHTML = `<span class="legend-dot" style="background:${color}"></span><span>${name}</span>`;
      item.addEventListener("click", () => filterBySchool(sid));
      container.appendChild(item);
    });
  }

  // B.1: 按学派筛选（点击图例切换）
  let activeSchoolFilter = null;
  function filterBySchool(schoolId) {
    if (activeSchoolFilter === schoolId) {
      activeSchoolFilter = null;
      domCache.nodeGroups.forEach(g => g.classList.remove("dimmed"));
      domCache.linkEls.forEach(ln => { ln.classList.remove("dimmed"); ln.classList.remove("highlighted"); });
      domCache.labelEls.forEach(tx => tx.style.opacity = 1);
      return;
    }
    activeSchoolFilter = schoolId;
    const schoolNodeIds = new Set(nodes.filter(n => n.schoolId === schoolId).map(n => n.id));
    domCache.nodeGroups.forEach((g, i) => {
      g.classList.toggle("dimmed", !schoolNodeIds.has(nodes[i].id));
    });
    domCache.linkEls.forEach((ln, i) => {
      const e = edges[i];
      const both = schoolNodeIds.has(e.source) && schoolNodeIds.has(e.target);
      ln.classList.toggle("dimmed", !both);
      ln.classList.remove("highlighted");
    });
    domCache.labelEls.forEach((tx, i) => {
      tx.style.opacity = schoolNodeIds.has(nodes[i].id) ? 1 : 0.15;
    });
  }

  // Public API
  window.GD = window.GD || {};
  window.GD.graph = {
    init,
    selectNode: highlight,
    clearSelection: clearHighlight,
    highlight,
    refresh: () => { render(); updateLabelText(); },
    updateLabels: updateLabelText,
    zoomIn: () => zoomBy(1.2),
    zoomOut: () => zoomBy(1 / 1.2),
    fit,
    recenter,
    flyTo,
    toggleLabels: () => { setLabelsVisible(!showLabels); return showLabels; },
    togglePhysics: () => togglePhysics(),
    buildLegend,
    filterBySchool,
    isLabelsVisible: () => showLabels,
    isPhysicsRunning: () => physicsRunning,
    getStats: () => ({ philosophers: nodes.length, relations: edges.length })
  };
})();
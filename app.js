(() => {
  "use strict";

  const SEM_FORNECEDOR = "SEM FORNECEDOR";

  /** @type {{ meta: object, lines: object[], consolidated: object[], bySupplier: Map, byPanel: Map } | null} */
  let state = null;

  const els = {
    fileInput: document.getElementById("fileInput"),
    btnExport: document.getElementById("btnExport"),
    dropZone: document.getElementById("dropZone"),
    obraInfo: document.getElementById("obraInfo"),
    kpiSection: document.getElementById("kpiSection"),
    kpiInsumos: document.getElementById("kpiInsumos"),
    kpiPecas: document.getElementById("kpiPecas"),
    kpiCusto: document.getElementById("kpiCusto"),
    kpiFornecedores: document.getElementById("kpiFornecedores"),
    kpiPaineis: document.getElementById("kpiPaineis"),
    toolbar: document.getElementById("toolbar"),
    searchInput: document.getElementById("searchInput"),
    filterFornecedor: document.getElementById("filterFornecedor"),
    filterPainel: document.getElementById("filterPainel"),
    tabs: document.getElementById("tabs"),
    mainContent: document.getElementById("mainContent"),
    viewFornecedor: document.getElementById("viewFornecedor"),
    viewConsolidado: document.getElementById("viewConsolidado"),
    viewPainel: document.getElementById("viewPainel"),
    statusMsg: document.getElementById("statusMsg"),
  };

  // ——— Utils ———

  function parseBRNumber(raw) {
    if (raw == null) return 0;
    let s = String(raw).trim();
    if (!s || s === "-" || s === "–" || s === "—") return 0;
    s = s.replace(/\s/g, "").replace(/R\$/gi, "");
    if (!s) return 0;
    // 1.323,00 or 330,00 or 12210
    if (s.includes(",")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/\./g, "");
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function formatBRNumber(n, decimals = 0) {
    return Number(n || 0).toLocaleString("pt-BR", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function formatMoney(n) {
    return Number(n || 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** Parse CSV text with `;` delimiter and quoted fields (may contain newlines). */
  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
        continue;
      }

      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ";") {
        row.push(field);
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else if (ch === "\r") {
        // ignore; handle \r\n via \n
      } else {
        field += ch;
      }
    }

    if (field.length || row.length) {
      row.push(field);
      rows.push(row);
    }

    return rows;
  }

  function cell(row, idx) {
    return (row[idx] ?? "").trim();
  }

  function isSubItem(value) {
    return /^\d+\.\d+/.test(value);
  }

  function isProductCode(value) {
    return /^\d{1,3}$/.test(value);
  }

  function isHeaderRow(row) {
    const a = cell(row, 0).toUpperCase();
    const b = cell(row, 1).toUpperCase();
    return (
      a === "CÓDIGO" ||
      a === "CODIGO" ||
      b === "SUB ITEM" ||
      (a === "" && b === "SUB ITEM")
    );
  }

  // ——— Domain parse ———

  function extractMeta(rows) {
    const meta = { cliente: "", obra: "", orcamento: "", data: "", responsavel: "" };

    for (const row of rows) {
      const label = cell(row, 1).toUpperCase();
      if (label === "CLIENTE") meta.cliente = cell(row, 3) || cell(row, 2);
      if (label === "OBRA") meta.obra = cell(row, 3) || cell(row, 2);
      if (label === "RESPONSÁVEL" || label === "RESPONSAVEL") {
        meta.responsavel = cell(row, 3) || cell(row, 2);
      }
      if (label.includes("ORÇAMENTO") || label.includes("ORCAMENTO")) {
        meta.orcamento = cell(row, 5) || cell(row, 4) || cell(row, 3);
      }
      if (label === "" && cell(row, 4).toUpperCase().includes("ORÇAMENTO")) {
        meta.orcamento = cell(row, 5);
        if (cell(row, 8).toUpperCase().includes("DATA") || cell(row, 7).toUpperCase().includes("DATA")) {
          meta.data = cell(row, 9) || cell(row, 8);
        }
      }
      // DATA: pattern in same row as ORÇAMENTO
      for (let i = 0; i < row.length - 1; i++) {
        if (cell(row, i).toUpperCase().startsWith("DATA")) {
          meta.data = cell(row, i + 1) || meta.data;
        }
        if (cell(row, i).toUpperCase().includes("ORÇAMENTO Nº") || cell(row, i).toUpperCase().includes("ORCAMENTO")) {
          if (!meta.orcamento) meta.orcamento = cell(row, i + 1);
        }
      }
    }

    return meta;
  }

  function parseBudget(text) {
    const rows = parseCSV(text);
    const meta = extractMeta(rows);
    const lines = [];

    let currentPanel = null;
    let panelQty = 1;
    let sawPanelQty = false;

    for (const row of rows) {
      if (!row.some((c) => String(c).trim())) continue;

      const c0 = cell(row, 0);
      const c1 = cell(row, 1);
      const c2 = cell(row, 2);

      // Product / panel header: ;16;QDL-TP1
      if (!c0 && isProductCode(c1) && c2 && !isSubItem(c1) && c2.toUpperCase() !== "QTDE") {
        currentPanel = {
          codigo: c1.replace(/^0+(?=\d)/, "") || c1,
          nome: c2,
          label: `${c1} — ${c2}`,
        };
        panelQty = 1;
        sawPanelQty = false;
        continue;
      }

      if (isHeaderRow(row)) continue;
      if (!currentPanel) continue;
      if (!isSubItem(c1)) continue;

      const codigo = c0;
      const subItem = c1;
      const qtdeComp = parseBRNumber(c2);
      const componente = cell(row, 3);
      const fabricanteRaw = cell(row, 6);
      const fabricante = fabricanteRaw || SEM_FORNECEDOR;
      const qtdeH = cell(row, 7);
      const custoUnit = parseBRNumber(cell(row, 10));

      if (!componente) continue;

      if (!sawPanelQty) {
        const h = parseBRNumber(qtdeH);
        panelQty = h > 0 ? h : 1;
        sawPanelQty = true;
      } else if (qtdeH && parseBRNumber(qtdeH) > 0) {
        // Rare: H filled again mid-block — keep first unless clearly new
        // Prefer first value of the block (already set)
      }

      const qtdeTotal = qtdeComp * panelQty;
      const custoTotal = custoUnit * qtdeTotal;

      lines.push({
        codigo,
        subItem,
        componente,
        fabricante,
        qtdeComp,
        qtdePainel: panelQty,
        qtdeTotal,
        custoUnit,
        custoTotal,
        painelCodigo: currentPanel.codigo,
        painelNome: currentPanel.nome,
        painelLabel: currentPanel.label,
      });
    }

    return { meta, lines };
  }

  function consolidateKey(line) {
    const code = (line.codigo || "").trim().toLowerCase();
    const desc = line.componente.trim().toLowerCase();
    const fab = line.fabricante.trim().toLowerCase();
    return `${code}||${desc}||${fab}`;
  }

  function buildAnalysis(parsed) {
    const map = new Map();

    for (const line of parsed.lines) {
      const key = consolidateKey(line);
      if (!map.has(key)) {
        map.set(key, {
          codigo: line.codigo,
          componente: line.componente,
          fabricante: line.fabricante,
          qtdeTotal: 0,
          custoUnit: line.custoUnit,
          custoTotal: 0,
          custosUnitarios: new Set(),
          origins: [],
        });
      }
      const item = map.get(key);
      item.qtdeTotal += line.qtdeTotal;
      item.custoTotal += line.custoTotal;
      item.custosUnitarios.add(line.custoUnit);
      item.origins.push({
        painelLabel: line.painelLabel,
        painelCodigo: line.painelCodigo,
        subItem: line.subItem,
        qtdeComp: line.qtdeComp,
        qtdePainel: line.qtdePainel,
        qtdeTotal: line.qtdeTotal,
        custoUnit: line.custoUnit,
        custoTotal: line.custoTotal,
      });
      // Prefer non-zero unit cost if mixed
      if (line.custoUnit > 0) item.custoUnit = line.custoUnit;
    }

    const consolidated = [...map.values()].map((item) => {
      const units = [...item.custosUnitarios];
      const custoUnit =
        item.qtdeTotal > 0 ? item.custoTotal / item.qtdeTotal : item.custoUnit;
      return {
        ...item,
        custoUnit,
        custoUnitVariavel: units.filter((u) => u > 0).length > 1,
        custosUnitarios: undefined,
      };
    });

    consolidated.sort((a, b) => {
      const fab = a.fabricante.localeCompare(b.fabricante, "pt-BR");
      if (fab !== 0) return fab;
      return a.componente.localeCompare(b.componente, "pt-BR");
    });

    const bySupplier = new Map();
    for (const item of consolidated) {
      if (!bySupplier.has(item.fabricante)) bySupplier.set(item.fabricante, []);
      bySupplier.get(item.fabricante).push(item);
    }

    const byPanel = new Map();
    for (const line of parsed.lines) {
      const key = line.painelLabel;
      if (!byPanel.has(key)) {
        byPanel.set(key, {
          label: line.painelLabel,
          codigo: line.painelCodigo,
          nome: line.painelNome,
          qtdePainel: line.qtdePainel,
          lines: [],
        });
      }
      byPanel.get(key).lines.push(line);
    }

    return {
      meta: parsed.meta,
      lines: parsed.lines,
      consolidated,
      bySupplier,
      byPanel,
    };
  }

  // ——— Filters ———

  function getFilters() {
    return {
      search: (els.searchInput.value || "").trim().toLowerCase(),
      fornecedor: els.filterFornecedor.value,
      painel: els.filterPainel.value,
    };
  }

  function matchSearch(item, search) {
    if (!search) return true;
    const blob = `${item.codigo || ""} ${item.componente} ${item.fabricante}`.toLowerCase();
    return blob.includes(search);
  }

  function filteredConsolidated() {
    if (!state) return [];
    const { search, fornecedor, painel } = getFilters();

    return state.consolidated.filter((item) => {
      if (fornecedor && item.fabricante !== fornecedor) return false;
      if (!matchSearch(item, search)) return false;
      if (painel) {
        const hit = item.origins.some((o) => o.painelLabel === painel);
        if (!hit) return false;
      }
      return true;
    });
  }

  function filteredLines() {
    if (!state) return [];
    const { search, fornecedor, painel } = getFilters();

    return state.lines.filter((line) => {
      if (fornecedor && line.fabricante !== fornecedor) return false;
      if (painel && line.painelLabel !== painel) return false;
      if (!matchSearch(line, search)) return false;
      return true;
    });
  }

  // ——— Render ———

  function setStatus(msg, isError = false) {
    els.statusMsg.textContent = msg || "";
    els.statusMsg.classList.toggle("error", !!isError);
  }

  function updateKPIs(items) {
    const insumos = items.length;
    const pecas = items.reduce((s, i) => s + i.qtdeTotal, 0);
    const custo = items.reduce((s, i) => s + i.custoTotal, 0);
    const fornecedores = new Set(items.map((i) => i.fabricante)).size;
    const labels = new Set();
    for (const item of items) {
      for (const o of item.origins || []) labels.add(o.painelLabel);
    }
    const painelCount =
      labels.size || (state ? state.byPanel.size : 0);

    els.kpiInsumos.textContent = formatBRNumber(insumos);
    els.kpiPecas.textContent = formatBRNumber(pecas);
    els.kpiCusto.textContent = formatMoney(custo);
    els.kpiFornecedores.textContent = formatBRNumber(fornecedores);
    els.kpiPaineis.textContent = formatBRNumber(painelCount);
  }

  function fillFilterOptions() {
    const fabs = [...state.bySupplier.keys()].sort((a, b) =>
      a.localeCompare(b, "pt-BR")
    );
    const paineis = [...state.byPanel.keys()];

    const prevFab = els.filterFornecedor.value;
    const prevPainel = els.filterPainel.value;

    els.filterFornecedor.innerHTML =
      `<option value="">Todos os fornecedores</option>` +
      fabs.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");

    els.filterPainel.innerHTML =
      `<option value="">Todos os painéis</option>` +
      paineis
        .map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`)
        .join("");

    if (fabs.includes(prevFab)) els.filterFornecedor.value = prevFab;
    if (paineis.includes(prevPainel)) els.filterPainel.value = prevPainel;
  }

  function tableHead() {
    return `<thead><tr>
      <th>Código</th>
      <th>Componente</th>
      <th>Fornecedor</th>
      <th class="num">Qtd total</th>
      <th class="num">Custo unit.</th>
      <th class="num">Custo total</th>
    </tr></thead>`;
  }

  function itemRow(item, showFab = true) {
    const warn = item.custoUnitVariavel
      ? ` title="Custo unitário varia entre painéis — exibido custo médio ponderado"`
      : "";
    return `<tr>
      <td class="code">${escapeHtml(item.codigo || "—")}</td>
      <td>${escapeHtml(item.componente)}</td>
      ${showFab ? `<td>${escapeHtml(item.fabricante)}</td>` : ""}
      <td class="num">${formatBRNumber(item.qtdeTotal)}</td>
      <td class="num"${warn}>${formatMoney(item.custoUnit)}</td>
      <td class="num">${formatMoney(item.custoTotal)}</td>
    </tr>`;
  }

  function renderFornecedor() {
    const items = filteredConsolidated();
    updateKPIs(items);

    if (!items.length) {
      els.viewFornecedor.innerHTML = `<p class="empty-state">Nenhum insumo com os filtros atuais.</p>`;
      return;
    }

    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.fabricante)) groups.set(item.fabricante, []);
      groups.get(item.fabricante).push(item);
    }

    const fabs = [...groups.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));
    let html = "";

    for (const fab of fabs) {
      const list = groups.get(fab);
      const subQtd = list.reduce((s, i) => s + i.qtdeTotal, 0);
      const subCusto = list.reduce((s, i) => s + i.custoTotal, 0);

      html += `<section class="group-block">
        <div class="group-header">
          <strong>${escapeHtml(fab)}</strong>
          <span>${list.length} itens · ${formatBRNumber(subQtd)} pç · ${formatMoney(subCusto)}</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr>
            <th>Código</th>
            <th>Componente</th>
            <th class="num">Qtd total</th>
            <th class="num">Custo unit.</th>
            <th class="num">Custo total</th>
          </tr></thead>
          <tbody>
            ${list.map((i) => itemRow(i, false)).join("")}
            <tr class="subtotal-row">
              <td colspan="2">Subtotal ${escapeHtml(fab)}</td>
              <td class="num">${formatBRNumber(subQtd)}</td>
              <td class="num"></td>
              <td class="num">${formatMoney(subCusto)}</td>
            </tr>
          </tbody>
        </table></div>
      </section>`;
    }

    els.viewFornecedor.innerHTML = html;
  }

  function renderConsolidado() {
    const items = filteredConsolidated();
    updateKPIs(items);

    if (!items.length) {
      els.viewConsolidado.innerHTML = `<p class="empty-state">Nenhum insumo com os filtros atuais.</p>`;
      return;
    }

    const totalQtd = items.reduce((s, i) => s + i.qtdeTotal, 0);
    const totalCusto = items.reduce((s, i) => s + i.custoTotal, 0);

    els.viewConsolidado.innerHTML = `<div class="table-wrap"><table>
      ${tableHead()}
      <tbody>
        ${items.map((i) => itemRow(i, true)).join("")}
        <tr class="subtotal-row">
          <td colspan="3">Total geral</td>
          <td class="num">${formatBRNumber(totalQtd)}</td>
          <td class="num"></td>
          <td class="num">${formatMoney(totalCusto)}</td>
        </tr>
      </tbody>
    </table></div>`;
  }

  function renderPainel() {
    const lines = filteredLines();
    // KPIs from consolidated filter for consistency when searching
    updateKPIs(filteredConsolidated());

    if (!lines.length) {
      els.viewPainel.innerHTML = `<p class="empty-state">Nenhum insumo com os filtros atuais.</p>`;
      return;
    }

    const groups = new Map();
    for (const line of lines) {
      if (!groups.has(line.painelLabel)) groups.set(line.painelLabel, []);
      groups.get(line.painelLabel).push(line);
    }

    let html = "";
    for (const [label, list] of groups) {
      const qtdePainel = list[0]?.qtdePainel ?? 1;
      const subQtd = list.reduce((s, i) => s + i.qtdeTotal, 0);
      const subCusto = list.reduce((s, i) => s + i.custoTotal, 0);

      html += `<section class="group-block">
        <div class="group-header">
          <strong>${escapeHtml(label)} <span>· QTDE item (H): ${formatBRNumber(qtdePainel)}</span></strong>
          <span>${list.length} linhas · ${formatBRNumber(subQtd)} pç · ${formatMoney(subCusto)}</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr>
            <th>Sub item</th>
            <th>Código</th>
            <th>Componente</th>
            <th>Fornecedor</th>
            <th class="num">Qtd/un</th>
            <th class="num">× H</th>
            <th class="num">Qtd total</th>
            <th class="num">Custo unit.</th>
            <th class="num">Custo total</th>
          </tr></thead>
          <tbody>
            ${list
              .map(
                (l) => `<tr>
              <td class="code">${escapeHtml(l.subItem)}</td>
              <td class="code">${escapeHtml(l.codigo || "—")}</td>
              <td>${escapeHtml(l.componente)}</td>
              <td>${escapeHtml(l.fabricante)}</td>
              <td class="num">${formatBRNumber(l.qtdeComp)}</td>
              <td class="num">${formatBRNumber(l.qtdePainel)}</td>
              <td class="num">${formatBRNumber(l.qtdeTotal)}</td>
              <td class="num">${formatMoney(l.custoUnit)}</td>
              <td class="num">${formatMoney(l.custoTotal)}</td>
            </tr>`
              )
              .join("")}
            <tr class="subtotal-row">
              <td colspan="6">Subtotal painel</td>
              <td class="num">${formatBRNumber(subQtd)}</td>
              <td class="num"></td>
              <td class="num">${formatMoney(subCusto)}</td>
            </tr>
          </tbody>
        </table></div>
      </section>`;
    }

    els.viewPainel.innerHTML = html;
  }

  function activeTab() {
    return document.querySelector(".tab.active")?.dataset.tab || "fornecedor";
  }

  function renderAll() {
    if (!state) return;
    const tab = activeTab();
    if (tab === "fornecedor") renderFornecedor();
    else if (tab === "consolidado") renderConsolidado();
    else renderPainel();
  }

  function showResultsUI(show) {
    els.kpiSection.classList.toggle("hidden", !show);
    els.toolbar.classList.toggle("hidden", !show);
    els.tabs.classList.toggle("hidden", !show);
    els.mainContent.classList.toggle("hidden", !show);
    els.btnExport.disabled = !show;
    els.dropZone.classList.toggle("hidden", show);
  }

  function updateObraInfo(meta, fileName) {
    const parts = [];
    if (meta.cliente) parts.push(meta.cliente);
    if (meta.obra) parts.push(meta.obra);
    if (meta.orcamento) parts.push(`Orçamento ${meta.orcamento}`);
    if (meta.data) parts.push(meta.data);
    els.obraInfo.textContent = parts.length
      ? parts.join(" · ")
      : `Arquivo: ${fileName}`;
  }

  // ——— Export ———

  function exportCSV() {
    if (!state) return;
    const items = filteredConsolidated();
    const header = [
      "Fornecedor",
      "Código",
      "Componente",
      "Qtd total",
      "Custo unit",
      "Custo total",
    ];

    const rows = items.map((i) => [
      i.fabricante,
      i.codigo || "",
      i.componente,
      String(i.qtdeTotal).replace(".", ","),
      i.custoUnit.toFixed(2).replace(".", ","),
      i.custoTotal.toFixed(2).replace(".", ","),
    ]);

    const escapeCell = (v) => {
      const s = String(v ?? "");
      if (/[;"\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };

    const body = [header, ...rows]
      .map((r) => r.map(escapeCell).join(";"))
      .join("\r\n");

    const blob = new Blob(["\uFEFF" + body], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    const obra = (state.meta.obra || "orcamento").replace(/[\\/:*?"<>|]/g, "_");
    a.href = url;
    a.download = `insumos_por_fornecedor_${obra}_${stamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(`Exportados ${items.length} insumos consolidados.`);
  }

  // ——— File load ———

  function processFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "");
        const parsed = parseBudget(text);
        if (!parsed.lines.length) {
          throw new Error(
            "Nenhum componente encontrado. Verifique se o CSV está no formato do orçamento (SUB ITEM / COMPONENTES)."
          );
        }
        state = buildAnalysis(parsed);
        updateObraInfo(state.meta, file.name);
        fillFilterOptions();
        els.searchInput.value = "";
        showResultsUI(true);
        document.querySelectorAll(".tab").forEach((t) => {
          const on = t.dataset.tab === "fornecedor";
          t.classList.toggle("active", on);
          t.setAttribute("aria-selected", on ? "true" : "false");
        });
        els.viewFornecedor.classList.remove("hidden");
        els.viewConsolidado.classList.add("hidden");
        els.viewPainel.classList.add("hidden");
        renderAll();
        setStatus(
          `${state.lines.length} linhas · ${state.consolidated.length} insumos consolidados · ${state.byPanel.size} painéis.`
        );
      } catch (err) {
        console.error(err);
        state = null;
        showResultsUI(false);
        setStatus(err.message || "Falha ao processar o CSV.", true);
      }
    };
    reader.onerror = () => setStatus("Não foi possível ler o arquivo.", true);
    reader.readAsText(file, "UTF-8");
  }

  // ——— Events ———

  els.fileInput.addEventListener("change", () => {
    const file = els.fileInput.files?.[0];
    processFile(file);
    els.fileInput.value = "";
  });

  els.btnExport.addEventListener("click", exportCSV);

  ["dragenter", "dragover"].forEach((ev) => {
    els.dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropZone.classList.add("dragover");
    });
  });

  ["dragleave", "drop"].forEach((ev) => {
    els.dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropZone.classList.remove("dragover");
    });
  });

  els.dropZone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) processFile(file);
  });

  els.tabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t === btn;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
    });
    const tab = btn.dataset.tab;
    els.viewFornecedor.classList.toggle("hidden", tab !== "fornecedor");
    els.viewConsolidado.classList.toggle("hidden", tab !== "consolidado");
    els.viewPainel.classList.toggle("hidden", tab !== "painel");
    renderAll();
  });

  const rerender = () => renderAll();
  els.searchInput.addEventListener("input", rerender);
  els.filterFornecedor.addEventListener("change", rerender);
  els.filterPainel.addEventListener("change", rerender);

  // Expose for validation in console / Node-less checks
  window.__OrcamentoAnalyser = {
    parseCSV,
    parseBudget,
    buildAnalysis,
    parseBRNumber,
  };
})();

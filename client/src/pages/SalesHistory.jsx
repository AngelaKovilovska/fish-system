import { useState, useEffect, useRef, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { createPortal } from 'react-dom';
import PdfPages from '../components/PdfPages';
import DateRangePicker, { dateRangeLabel } from '../components/DateRangePicker';
import { IS_IOS, fetchPdfBytes, canSharePdf, sharePdf, printPdfViaImages } from '../lib/printPdf';
import { useNavigate } from 'react-router-dom';
import { api, documentUrl, downloadFile, salesDetailPdfUrl } from '../lib/api';
import { useBack } from '../lib/useBack';
import {
  Plus, FileText, Printer, Trash2, ShoppingCart, Users, Pencil, Save, X,
  ChevronDown, ChevronUp, ChevronLeft, Search, Calendar, Filter,
  TrendingUp, Package, Download, Eye,
} from 'lucide-react';
import { formatDateShortMK, fmtInt, todayStr } from '../lib/utils';

// Статус на плаќање → { label, cls }
// Телефон/таблет: iframe не рендерира PDF → прикажуваме страници преку pdf.js
const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;

const PAYMENT_METHODS = [
  { value: 'фактура', label: 'Фактура' },
  { value: 'готово', label: 'Готово' },
  { value: 'гратис', label: 'Гратис' },
];

function paymentBadge(sale) {
  if (sale.payment_status === 'платено') {
    return { label: sale.paid_at ? `Платено ${formatDateShortMK(sale.paid_at)}` : 'Платено', cls: 'pill-success' };
  }
  if (sale.due_date) {
    const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(sale.due_date.slice(0, 10) + 'T00:00:00')) / 86400000);
    if (days > 0) return { label: `Доцни ${days} ${days === 1 ? 'ден' : 'дена'}`, cls: 'pill-danger' };
  }
  return { label: 'Неплатено', cls: 'pill-warning' };
}

export default function SalesHistory() {
  const isAdmin = useAuth().user?.role === 'admin'; // бришење е само за админ
  const navigate = useNavigate();
  const goBack = useBack('/production');
  const [sales, setSales] = useState([]);
  const [buyers, setBuyers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [tab, setTab] = useState('sales');
  const [expandedSale, setExpandedSale] = useState(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [filterProduct, setFilterProduct] = useState('');
  const [filterMethod, setFilterMethod] = useState('');
  const [filterBuyer, setFilterBuyer] = useState(''); // '' = all
  const [filterPaid, setFilterPaid] = useState('all'); // all | paid | unpaid
  // Листата се прикажува на делови („Вчитај уште“) — долги листи забавуваат на телефон
  const PAGE_SIZE = 30;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [showFilters, setShowFilters] = useState(false);

  // Document preview modal: { url (API), docType, fileName }
  const [previewDoc, setPreviewDoc] = useState(null);
  const [printing, setPrinting] = useState(false);
  const previewFrameRef = useRef(null);

  // Buyer editing
  const [editingBuyer, setEditingBuyer] = useState(null);
  const [buyerForm, setBuyerForm] = useState({ name: '', edb: '', address: '', contact_person: '', phone: '', email: '' });

  useEffect(() => { loadData(); }, []);
  // При промена на филтер → листата почнува од почеток
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [searchQuery, filterFrom, filterTo, filterProduct, filterMethod, filterBuyer, filterPaid]);

  async function loadData() {
    try {
      const [salesRes, buyersRes] = await Promise.all([
        api.getSales({ limit: 5000 }), // сите продажби — збировите и филтрите мора да ги опфатат и постарите
        api.getBuyers(),
      ]);
      setSales(salesRes.sales || []);
      setBuyers(buyersRes.buyers || []);
    } catch { setError('Грешка при вчитување'); }
    finally { setLoading(false); }
  }

  // Filtered & sorted sales — сите филтри освен начинот на плаќање (за картичките Фактура / Готово / Гратис)
  const baseSales = useMemo(() => {
    let result = [...sales];

    // Sort newest first
    result.sort((a, b) => new Date(b.sale_date) - new Date(a.sale_date));

    // Датум од–до
    if (filterFrom) result = result.filter(s => String(s.sale_date).slice(0, 10) >= filterFrom);
    if (filterTo) result = result.filter(s => String(s.sale_date).slice(0, 10) <= filterTo);

    // Filter by buyer
    if (filterBuyer) {
      result = result.filter(s => s.buyer_name === filterBuyer);
    }
    // Производ (продажби што содржат тој производ)
    if (filterProduct) result = result.filter(s => (s.items || []).some(i => i.code === filterProduct));
    // Платени / неплатени / сите
    if (filterPaid === 'unpaid') result = result.filter(s => s.payment_status !== 'платено');
    if (filterPaid === 'paid') result = result.filter(s => s.payment_status === 'платено');

    // Search by invoice number or buyer name
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter(s =>
        (s.invoice_number || '').toLowerCase().includes(q) ||
        (s.buyer_name || '').toLowerCase().includes(q) ||
        (s.dispatch_number || '').toLowerCase().includes(q)
      );
    }

    return result;
  }, [sales, filterFrom, filterTo, filterBuyer, filterProduct, filterPaid, searchQuery]);

  // Начин на плаќање
  const filteredSales = useMemo(
    () => (filterMethod ? baseSales.filter(s => s.payment_method === filterMethod) : baseSales),
    [baseSales, filterMethod]
  );

  // Збир по начин на плаќање (не зависи од избраниот начин, за да се гледаат сите три)
  const methodStats = useMemo(() => PAYMENT_METHODS.map(m => {
    const list = baseSales.filter(s => s.payment_method === m.value);
    return { ...m, count: list.length, amount: list.reduce((a, x) => a + parseFloat(x.total || 0), 0) };
  }), [baseSales]);

  // Summary stats
  const stats = useMemo(() => {
    const totalAmount = filteredSales.reduce((s, x) => s + parseFloat(x.total || 0), 0);
    const totalKg = filteredSales.reduce((s, x) =>
      s + (x.items || []).reduce((ss, i) => ss + parseFloat(i.quantity_kg || 0), 0), 0);
    const uniqueBuyers = new Set(filteredSales.map(s => s.buyer_name)).size;
    const unpaid = filteredSales.filter(s => s.payment_status !== 'платено');
    const unpaidAmount = unpaid.reduce((s, x) => s + parseFloat(x.total || 0), 0);
    return { count: filteredSales.length, totalAmount, totalKg, uniqueBuyers, unpaidCount: unpaid.length, unpaidAmount };
  }, [filteredSales]);

  // Unique buyer names for filter
  const buyerNames = useMemo(() => {
    const names = [...new Set(sales.map(s => s.buyer_name).filter(Boolean))];
    return names.sort();
  }, [sales]);

  async function handleDeleteSale(id) {
    if (!confirm('Избриши ја продажбата? Залихата ќе се врати.')) return;
    try {
      await api.deleteSale(id);
      await loadData();
    } catch (err) { setError(err.message); }
  }

  // Buyer CRUD
  function startEditBuyer(b) {
    setEditingBuyer(b.id);
    setBuyerForm({ name: b.name, edb: b.edb || '', address: b.address || '', contact_person: b.contact_person || '', phone: b.phone || '', email: b.email || '', is_individual: !!b.is_individual });
  }

  async function saveBuyer() {
    if (!buyerForm.name) return setError('Потребно е име');
    try {
      await api.updateBuyer(editingBuyer, buyerForm);
      setEditingBuyer(null);
      setSuccess('Купувачот е ажуриран');
      await loadData();
      setTimeout(() => setSuccess(''), 3000);
    } catch (err) { setError(err.message); }
  }

  async function deleteBuyer(id) {
    if (!confirm('Избриши го купувачот?')) return;
    try {
      await api.deleteBuyer(id);
      await loadData();
    } catch (err) { setError(err.message); }
  }

  const DOC_LABELS = { invoice: 'Фактура', commercial: 'Комерцијален', declaration: 'Декларација', origin: 'Потекло' };

  // Отвори официјален PDF (пополнет урнек) во preview — директно од API (иста домена)
  async function openPreview(saleId, docType) {
    try {
      const sale = await api.getSale(saleId);
      const invoiceNum = sale.invoice_number || sale.dispatch_number || saleId;
      const fileName = `${DOC_LABELS[docType]}_${invoiceNum}`.replace(/[\s/\\:*?"<>|]/g, '_');
      const url = documentUrl(docType, saleId);
      // На телефон PDF-от се вчитува однапред (за приказ преку pdf.js и за Сподели/Печати без чекање)
      const bytes = IS_MOBILE ? await fetchPdfBytes(url) : null;
      setPreviewDoc({ url, docType, fileName, bytes });
    } catch (err) {
      setError('Грешка при отворање: ' + err.message);
    }
  }

  function closePreview() { setPreviewDoc(null); }

  // Печати го истиот PDF
  async function handlePreviewPrint() {
    if (!previewDoc) return;
    // На телефон iframe со PDF не може да печати → страниците се исцртуваат како слики (А4, без маргини)
    // и се отвора дијалогот за печатење на уредот
    if (IS_MOBILE) {
      if (printing) return;
      // iPhone/iPad: печатење на веб-страница секогаш се смалува → системски лист „Сподели“ → „Печати“ (вистинска големина)
      if (IS_IOS && canSharePdf()) {
        sharePdf(previewDoc.bytes, previewDoc.fileName, DOC_LABELS[previewDoc.docType]).catch(() => {});
        return;
      }
      setPrinting(true);
      try { await printPdfViaImages(previewDoc.bytes); }
      catch (err) { setError('Печатењето не успеа: ' + err.message); }
      finally { setPrinting(false); }
      return;
    }
    try {
      previewFrameRef.current.contentWindow.focus();
      previewFrameRef.current.contentWindow.print();
    } catch {
      window.open(previewDoc.url, '_blank');
    }
  }

  // Симни го истиот PDF
  function handlePreviewDownload() {
    if (!previewDoc) return;
    const a = document.createElement('a');
    a.href = `${previewDoc.url}?download=1`;
    a.download = `${previewDoc.fileName}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function clearFilters() {
    setSearchQuery('');
    setFilterFrom(''); setFilterTo('');
    setFilterBuyer(''); setFilterProduct(''); setFilterMethod('');
    setFilterPaid('all');
  }

  // Параметри за PDF извештај (на меморандум) според тековните филтри
  const pdfFilterParams = () => {
    const p = { from: filterFrom || '2000-01-01', to: filterTo || '2100-12-31' };
    const b = buyers.find(x => x.name === filterBuyer); if (b) p.buyer_id = b.id;
    if (filterProduct) { const it = sales.flatMap(x => x.items || []).find(i => i.code === filterProduct); if (it) p.product_type_id = it.product_type_id; }
    if (filterMethod) p.payment_method = filterMethod;
    if (filterPaid === 'paid') p.paid = 'paid';
    if (filterPaid === 'unpaid') p.paid = 'unpaid';
    return p;
  };
  const hasActiveFilters = searchQuery || filterFrom || filterTo || filterBuyer || filterProduct || filterMethod || filterPaid !== 'all';
  const productCodes = useMemo(() => [...new Set(sales.flatMap(s => (s.items || []).map(i => i.code)).filter(Boolean))].sort(), [sales]);

  // Збир по производ за филтрираните продажби (кг и денари) — корисно кога е избран купувач
  const productSummary = useMemo(() => {
    const map = {};
    for (const sale of filteredSales) {
      for (const it of (sale.items || [])) {
        const k = it.code || it.name || '?';
        if (!map[k]) map[k] = { code: k, kg: 0, amount: 0 };
        map[k].kg += parseFloat(it.quantity_kg) || 0;
        map[k].amount += parseFloat(it.amount) || 0;
      }
    }
    return Object.values(map).sort((a, b) => b.amount - a.amount);
  }, [filteredSales]);

  // Означи платено/неплатено; датумот на плаќање може да се смени (стандардно денес)
  async function setPaid(sale, paid, date) {
    const paidAt = paid ? (date || todayStr()) : null;
    try {
      await api.setSalePayment(sale.id, paid, paidAt);
      setSales(prev => prev.map(s => s.id === sale.id
        ? { ...s, payment_status: paid ? 'платено' : 'неплатено', paid_at: paidAt }
        : s));
    } catch (err) { setError(err.message); }
  }
  function togglePaid(sale) { setPaid(sale, sale.payment_status !== 'платено'); }

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto space-y-4">
        <div className="skeleton h-10 w-48" />
        <div className="skeleton h-24 w-full" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto">
      {/* Document Preview Modal — portal во body за да не зависи од transform на родители */}
      {previewDoc && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-3" style={{ background: 'rgba(0,0,0,0.65)' }}
          onClick={e => { if (e.target === e.currentTarget) closePreview(); }}>
          <div className="bg-(--surface) rounded-xl shadow-2xl flex flex-col" style={{ width: 'min(96vw, 1100px)', height: 'min(94vh, 1200px)' }}>
            {/* Modal header */}
            <div className="flex items-center justify-between px-5 py-3 border-b border-(--border)">
              <h3 className="font-semibold text-sm">{DOC_LABELS[previewDoc.docType]}</h3>
              <div className="flex items-center gap-2">
                <button onClick={handlePreviewPrint} disabled={printing} className="btn-primary text-xs flex items-center gap-1.5 px-3 py-1.5">
                  {printing
                    ? <><span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Подготовка…</>
                    : <><Printer size={14} /> Печати</>}
                </button>
                <button onClick={handlePreviewDownload} className="btn-ghost text-xs flex items-center gap-1.5 px-3 py-1.5">
                  <Download size={14} /> Симни
                </button>
                <button onClick={closePreview} className="btn-ghost p-1.5 rounded-lg">
                  <X size={16} />
                </button>
              </div>
            </div>
            {/* Preview iframe */}
            <div className="flex-1 overflow-hidden p-3">
              {IS_MOBILE ? (
                <PdfPages data={previewDoc.bytes} />
              ) : (
                <iframe
                  ref={previewFrameRef}
                  src={previewDoc.url}
                  title="preview"
                  className="w-full h-full rounded-lg border border-(--border)"
                  style={{ background: '#fff' }}
                />
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Header */}
      <div className="flex items-center gap-2 mb-4 animate-in">
        <button onClick={goBack} className="btn-ghost text-sm flex-shrink-0 !px-2.5" aria-label="Назад">
          <ChevronLeft size={18} />
        </button>
        <div className="w-10 h-10 rounded-2xl flex items-center justify-center flex-shrink-0"
          style={{ background: 'linear-gradient(135deg, var(--primary), var(--primary-deep))' }}>
          <ShoppingCart size={20} className="text-white" />
        </div>
        <div className="flex-1">
          <h1 className="page-title !mb-0">Продажби</h1>
          <p className="text-xs text-(--text-secondary) mt-0.5">Историја и документи</p>
        </div>
        <button onClick={() => navigate('/production/sales')} className="btn-primary text-sm flex items-center gap-1.5">
          <Plus size={16} /> Нова
        </button>
      </div>

      {error && <div className="alert alert-error mb-4 animate-in">{error}</div>}
      {success && <div className="alert alert-success mb-4 animate-in">{success}</div>}

      {/* Tabs */}
      <div className="flex gap-1 mb-4 p-1 rounded-xl bg-(--surface-elevated) border border-(--border)">
        <button onClick={() => setTab('sales')}
          className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all ${tab === 'sales' ? 'bg-(--primary) text-white shadow-sm' : 'text-(--text-secondary)'}`}>
          Продажби ({sales.length})
        </button>
        <button onClick={() => setTab('buyers')}
          className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all ${tab === 'buyers' ? 'bg-(--primary) text-white shadow-sm' : 'text-(--text-secondary)'}`}>
          <Users size={13} className="inline mr-1" />Купувачи ({buyers.length})
        </button>
      </div>

      {/* ═══ SALES TAB ═══ */}
      {tab === 'sales' && (
        <>
          {/* Summary stats */}
          {sales.length > 0 && (
            <div className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-2 mb-4 animate-in">
              <div className="rounded-(--r-md) bg-(--surface) border border-(--border) p-2.5 text-center">
                <div className="text-[10px] text-(--text-muted) uppercase tracking-wide mb-0.5"
                  style={{ fontFamily: 'Sora, sans-serif' }}>Продажби</div>
                <div className="text-base font-bold text-(--text-primary)">{stats.count}</div>
              </div>
              <div className="rounded-(--r-md) bg-(--surface) border border-(--border) p-2.5 text-center">
                <div className="text-[10px] text-(--text-muted) uppercase tracking-wide mb-0.5"
                  style={{ fontFamily: 'Sora, sans-serif' }}>Вкупно</div>
                <div className="text-base font-bold text-(--primary)">{fmtInt(stats.totalAmount)} ден</div>
              </div>
              <div className="rounded-(--r-md) bg-(--surface) border border-(--border) p-2.5 text-center">
                <div className="text-[10px] text-(--text-muted) uppercase tracking-wide mb-0.5"
                  style={{ fontFamily: 'Sora, sans-serif' }}>Количина</div>
                <div className="text-base font-bold text-(--text-primary)">{stats.totalKg.toFixed(1)} кг</div>
              </div>
              <button type="button" onClick={() => setFilterPaid(v => (v === 'unpaid' ? 'all' : 'unpaid'))}
                className={`rounded-(--r-md) bg-(--surface) border p-2.5 text-center transition-colors ${filterPaid === 'unpaid' ? 'border-(--danger)' : 'border-(--border)'}`}>
                <div className="text-[10px] text-(--text-muted) uppercase tracking-wide mb-0.5"
                  style={{ fontFamily: 'Sora, sans-serif' }}>Неплатено</div>
                <div className={`text-base font-bold ${stats.unpaidCount > 0 ? 'text-(--danger)' : 'text-(--text-primary)'}`}>
                  {fmtInt(stats.unpaidAmount)} ден
                </div>
                <div className="text-[9px] text-(--text-muted)">{stats.unpaidCount} факт.</div>
              </button>
              {/* По начин на плаќање — клик филтрира */}
              <div className="col-span-2 min-[420px]:col-span-4 grid grid-cols-3 gap-2">
                {methodStats.map(m => (
                  <button key={m.value} type="button" onClick={() => setFilterMethod(v => (v === m.value ? '' : m.value))}
                    className={`rounded-(--r-md) bg-(--surface) border p-2.5 text-center transition-colors ${filterMethod === m.value ? 'border-(--primary)' : 'border-(--border)'}`}>
                    <div className="text-[10px] text-(--text-muted) uppercase tracking-wide mb-0.5"
                      style={{ fontFamily: 'Sora, sans-serif' }}>{m.label}</div>
                    <div className="text-base font-bold text-(--text-primary)">{fmtInt(m.amount)} ден</div>
                    <div className="text-[9px] text-(--text-muted)">{m.count} факт.</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Search + filter toggle */}
          {sales.length > 0 && (
            <div className="mb-4 animate-in space-y-2">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-(--text-muted)" />
                  <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
                    className="input-base text-sm !pl-8" placeholder="Пребарај по фактура или купувач..." />
                </div>
                <button onClick={() => setShowFilters(!showFilters)}
                  className={`btn-ghost text-xs flex items-center gap-1 flex-shrink-0 ${hasActiveFilters ? '!text-(--primary) !border-(--primary)' : ''}`}>
                  <Filter size={14} />
                  {hasActiveFilters && <span className="w-1.5 h-1.5 rounded-full bg-(--primary)" />}
                </button>
              </div>

              {/* Filters panel */}
              {showFilters && (
                <div className="bg-(--surface) border border-(--border) rounded-(--r-md) p-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-semibold text-(--text-muted) uppercase mb-1">Датум (ден или период)</label>
                      <DateRangePicker value={{ from: filterFrom, to: filterTo }} onChange={({ from, to }) => { setFilterFrom(from); setFilterTo(to); }} />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-(--text-muted) uppercase mb-1">Купувач</label>
                      <select value={filterBuyer} onChange={e => setFilterBuyer(e.target.value)}
                        className="input-base text-xs">
                        <option value="">Сите купувачи</option>
                        {buyerNames.map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-(--text-muted) uppercase mb-1">Производ</label>
                      <select value={filterProduct} onChange={e => setFilterProduct(e.target.value)} className="input-base text-xs">
                        <option value="">Сите производи</option>
                        {productCodes.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-(--text-muted) uppercase mb-1">Начин на плаќање</label>
                      <select value={filterMethod} onChange={e => setFilterMethod(e.target.value)} className="input-base text-xs">
                        <option value="">Сите</option>
                        <option value="фактура">Фактура</option>
                        <option value="готово">Готово</option>
                        <option value="гратис">Гратис</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-(--text-muted) uppercase mb-1">Статус</label>
                      <select value={filterPaid} onChange={e => setFilterPaid(e.target.value)} className="input-base text-xs">
                        <option value="all">Сите</option>
                        <option value="paid">Платени</option>
                        <option value="unpaid">Неплатени</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    {hasActiveFilters ? (
                      <button onClick={clearFilters} className="btn-ghost text-[10px] flex items-center gap-1 text-(--danger)">
                        <X size={12} /> Тргни филтри
                      </button>
                    ) : <span />}
                    <div className="flex gap-2">
                      <button type="button" onClick={() => window.open(salesDetailPdfUrl(pdfFilterParams()), '_blank')}
                        className="btn-primary text-xs !px-3 !py-1.5 flex items-center gap-1.5">
                        <FileText size={13} /> PDF на меморандум
                      </button>
                      <button type="button" onClick={() => downloadFile(`/reports/sales-detail/pdf?${new URLSearchParams(pdfFilterParams()).toString()}`, 'Prodazbi.pdf').catch(e => setError(e.message))}
                        className="btn-ghost text-xs !px-3 !py-1.5 flex items-center gap-1.5">
                        <Download size={13} /> Симни
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Збир по производ за избраниот купувач / филтер */}
          {(filterBuyer || filterFrom || filterTo || filterProduct || filterMethod || filterPaid !== 'all') && productSummary.length > 0 && (
            <div className="rounded-(--r-md) border border-(--border) overflow-hidden mb-3 animate-in">
              <div className="px-3 py-2 bg-(--surface) flex items-center justify-between">
                <p className="text-xs font-semibold text-(--text-secondary)" style={{ fontFamily: 'Sora, sans-serif' }}>
                  По производ{filterBuyer ? ` — ${filterBuyer}` : ''}{(filterFrom || filterTo) ? ` · ${dateRangeLabel({ from: filterFrom, to: filterTo })}` : ''}
                </p>
                <span className="text-[10px] text-(--text-muted)">{filteredSales.length} факт.</span>
              </div>
              <table className="table-modern">
                <thead><tr><th>Производ</th><th className="text-right">кг</th><th className="text-right">ден</th></tr></thead>
                <tbody>
                  {productSummary.map(p => (
                    <tr key={p.code}>
                      <td className="font-medium">{p.code}</td>
                      <td className="text-right tabular-nums">{p.kg.toFixed(2)}</td>
                      <td className="text-right font-semibold text-(--primary) tabular-nums">{fmtInt(p.amount)}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-(--border)">
                    <td className="font-bold">Вкупно</td>
                    <td className="text-right font-bold tabular-nums">{productSummary.reduce((s, p) => s + p.kg, 0).toFixed(2)}</td>
                    <td className="text-right font-bold text-(--primary) tabular-nums">{fmtInt(productSummary.reduce((s, p) => s + p.amount, 0))}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {/* Sales list */}
          {filteredSales.length === 0 ? (
            <div className="card text-center py-12 animate-in">
              <ShoppingCart size={40} className="mx-auto mb-3 text-(--text-muted)" />
              <p className="text-sm text-(--text-secondary)">
                {hasActiveFilters ? 'Нема продажби со овие филтри' : 'Нема продажби'}
              </p>
              {hasActiveFilters && (
                <button onClick={clearFilters} className="btn-ghost text-xs mt-2 text-(--primary)">
                  Тргни филтри
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSales.slice(0, visibleCount).map((sale, idx) => {
                const isExpanded = expandedSale === sale.id;
                const totalKg = (sale.items || []).reduce((s, i) => s + parseFloat(i.quantity_kg || 0), 0);
                return (
                  <div key={sale.id} className={`card animate-in-delay-${Math.min(idx, 5)}`}>
                    {/* Main row — always visible */}
                    <div className="flex items-start justify-between cursor-pointer"
                      onClick={() => setExpandedSale(isExpanded ? null : sale.id)}>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-bold text-(--text-primary) whitespace-nowrap" style={{ fontFamily: 'Sora, sans-serif' }}>
                          {sale.invoice_number}
                        </h3>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span className="pill pill-blue text-[9px]">{sale.payment_method}</span>
                          {(() => { const b = paymentBadge(sale); return <span className={`pill ${b.cls} text-[9px]`}>{b.label}</span>; })()}
                        </div>
                        <p className="text-xs text-(--text-secondary) mt-0.5">
                          {sale.buyer_name} • {formatDateShortMK(sale.sale_date)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0 ml-3">
                        <div className="text-right">
                          <span className="text-sm font-bold text-(--primary) whitespace-nowrap">{fmtInt(sale.total)} ден</span>
                          <p className="text-[10px] text-(--text-muted)">{totalKg.toFixed(1)} кг</p>
                        </div>
                        {isExpanded ? <ChevronUp size={14} className="text-(--text-muted)" /> : <ChevronDown size={14} className="text-(--text-muted)" />}
                      </div>
                    </div>

                    {/* Items pills — always visible */}
                    {sale.items && sale.items.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {sale.items.map(item => (
                          <span key={item.id} className="text-[10px] px-2 py-0.5 rounded-full bg-(--surface-elevated) text-(--text-secondary) border border-(--border)">
                            {item.code}: {parseFloat(item.quantity_kg).toFixed(1)}кг × {parseFloat(item.price_per_kg).toFixed(0)}ден
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Document buttons — always visible */}
                    <div className="flex gap-2 flex-wrap mt-3 pt-2 border-t border-(--border)">
                      <button onClick={(e) => { e.stopPropagation(); openPreview(sale.id, 'invoice'); }}
                        className="btn-ghost text-[11px] flex items-center gap-1 py-1.5">
                        <Eye size={12} /> Фактура
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); openPreview(sale.id, 'commercial'); }}
                        className="btn-ghost text-[11px] flex items-center gap-1 py-1.5">
                        <Eye size={12} /> Комерцијален
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); openPreview(sale.id, 'declaration'); }}
                        className="btn-ghost text-[11px] flex items-center gap-1 py-1.5">
                        <Eye size={12} /> Декларација
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); openPreview(sale.id, 'origin'); }}
                        className="btn-ghost text-[11px] flex items-center gap-1 py-1.5">
                        <Eye size={12} /> Потекло
                      </button>
                    </div>

                    {/* Expanded details */}
                    {isExpanded && (
                      <div className="mt-3 pt-3 border-t border-(--border) space-y-2">
                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                          <div>
                            <span className="text-(--text-muted)">Испратница: </span>
                            <span className="font-medium">{sale.dispatch_number || '—'}</span>
                          </div>
                          <div>
                            <span className="text-(--text-muted)">ДДВ: </span>
                            <span className="font-medium">{parseFloat(sale.vat_rate) > 0 ? `${parseFloat(sale.vat_rate)}% (${parseFloat(sale.vat_amount).toFixed(0)} ден)` : 'без ДДВ'}</span>
                          </div>
                          {sale.lot_number && (
                            <div>
                              <span className="text-(--text-muted)">LOT: </span>
                              <span className="font-medium">{sale.lot_number}</span>
                            </div>
                          )}
                          {sale.transport_vehicle && (
                            <div>
                              <span className="text-(--text-muted)">Возило: </span>
                              <span className="font-medium">{sale.transport_vehicle}</span>
                            </div>
                          )}
                          {sale.due_date && (
                            <div>
                              <span className="text-(--text-muted)">Рок: </span>
                              <span className="font-medium">{formatDateShortMK(sale.due_date)}</span>
                            </div>
                          )}
                          <div>
                            <span className="text-(--text-muted)">Основица: </span>
                            <span className="font-medium">{parseFloat(sale.subtotal).toFixed(2)} ден</span>
                          </div>
                        </div>
                        {sale.notes && (
                          <p className="text-[11px] text-(--text-muted) italic">📝 {sale.notes}</p>
                        )}
                        <div className="flex justify-end gap-1 flex-wrap">
                          <label className="flex items-center gap-1.5 text-[11px] cursor-pointer select-none mr-auto pl-1">
                            <input type="checkbox" checked={sale.payment_status === 'платено'} onChange={() => togglePaid(sale)}
                              className="w-3.5 h-3.5 accent-[#16a34a]" />
                            <span className={sale.payment_status === 'платено' ? 'text-[#16a34a] font-semibold' : 'text-(--text-secondary)'}>
                              {sale.payment_status === 'платено' ? 'Платено' : 'Неплатено'}
                            </span>
                          </label>
                          {sale.payment_status === 'платено' && (
                            <input type="date" value={(sale.paid_at || '').slice(0, 10)} title="Датум на плаќање"
                              onChange={e => { if (e.target.value) setPaid(sale, true, e.target.value); }}
                              className="input-base text-[11px] !py-0.5 !px-1.5 w-[130px] mr-auto" />
                          )}
                          <button onClick={() => navigate(`/production/sales/${sale.id}/edit`)}
                            className="btn-ghost text-[11px] text-(--primary) flex items-center gap-1">
                            <Pencil size={12} /> Уреди
                          </button>
                          {isAdmin && (
                            <button onClick={() => handleDeleteSale(sale.id)}
                              className="btn-ghost text-[11px] text-(--danger) hover:bg-[rgba(239,68,68,0.08)] flex items-center gap-1">
                              <Trash2 size={12} /> Избриши
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              {filteredSales.length > visibleCount && (
                <button type="button" onClick={() => setVisibleCount(c => c + PAGE_SIZE)} className="btn-secondary w-full py-3 text-sm">
                  Вчитај уште ({filteredSales.length - visibleCount} преостанати)
                </button>
              )}
            </div>
          )}
        </>
      )}

      {/* ═══ BUYERS TAB ═══ */}
      {tab === 'buyers' && (
        <>
          {buyers.length === 0 ? (
            <div className="card text-center py-12 animate-in">
              <Users size={40} className="mx-auto mb-3 text-(--text-muted)" />
              <p className="text-sm text-(--text-secondary)">Нема зачувани купувачи</p>
              <p className="text-xs text-(--text-muted) mt-1">Купувачите се додаваат при нова продажба</p>
            </div>
          ) : (
            <div className="space-y-3">
              {buyers.map((b, idx) => (
                <div key={b.id} className={`card animate-in-delay-${Math.min(idx, 5)}`}>
                  {editingBuyer === b.id ? (
                    // Edit form
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input type="text" value={buyerForm.name} onChange={e => setBuyerForm({ ...buyerForm, name: e.target.value })}
                          className="input-base text-sm" placeholder="Име *" />
                        <input type="text" value={buyerForm.edb} onChange={e => setBuyerForm({ ...buyerForm, edb: e.target.value })}
                          className="input-base text-sm" placeholder="ЕДБ" />
                        <input type="text" value={buyerForm.address} onChange={e => setBuyerForm({ ...buyerForm, address: e.target.value })}
                          className="input-base text-sm col-span-2" placeholder="Адреса" />
                        <input type="text" value={buyerForm.contact_person} onChange={e => setBuyerForm({ ...buyerForm, contact_person: e.target.value })}
                          className="input-base text-sm" placeholder="Контакт лице" />
                        <input type="text" value={buyerForm.phone} onChange={e => setBuyerForm({ ...buyerForm, phone: e.target.value })}
                          className="input-base text-sm" placeholder="Телефон" />
                        <input type="email" value={buyerForm.email} onChange={e => setBuyerForm({ ...buyerForm, email: e.target.value })}
                          className="input-base text-sm col-span-2" placeholder="Email" />
                        <label className="col-span-2 flex items-center gap-2 text-xs text-(--text-secondary) cursor-pointer">
                          <input type="checkbox" checked={!!buyerForm.is_individual}
                            onChange={e => setBuyerForm({ ...buyerForm, is_individual: e.target.checked, edb: e.target.checked ? '' : buyerForm.edb })}
                            className="w-4 h-4 rounded accent-(--primary)" />
                          Физичко лице
                        </label>
                      </div>
                      <div className="flex gap-2 justify-end">
                        <button onClick={() => setEditingBuyer(null)} className="btn-ghost text-xs flex items-center gap-1">
                          <X size={13} /> Откажи
                        </button>
                        <button onClick={saveBuyer} className="btn-primary text-xs flex items-center gap-1">
                          <Save size={13} /> Зачувај
                        </button>
                      </div>
                    </div>
                  ) : (
                    // Display
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl flex items-center justify-center text-[11px] font-bold flex-shrink-0"
                        style={{ background: 'var(--primary-muted)', color: 'var(--primary)' }}>
                        {b.name[0]}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-(--text-primary)">{b.name}{b.is_individual && <span className="pill pill-blue text-[9px] ml-2">физичко лице</span>}</p>
                        {b.edb && <p className="text-[10px] text-(--text-muted)">ЕДБ: {b.edb}</p>}
                        {b.address && <p className="text-[10px] text-(--text-muted)">{b.address}</p>}
                        {b.phone && <p className="text-[10px] text-(--text-muted)">{b.phone}</p>}
                      </div>
                      <div className="flex gap-1">
                        <button onClick={() => startEditBuyer(b)} className="btn-ghost p-1.5 text-(--text-secondary)">
                          <Pencil size={13} />
                        </button>
                        <button onClick={() => deleteBuyer(b.id)} className="btn-ghost p-1.5 text-(--danger)">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

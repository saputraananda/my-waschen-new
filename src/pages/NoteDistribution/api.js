/** Konfigurasi axios Distribusi Nota. outletId dikirim di query (dipakai server untuk Manajemen). */
export const distCfg = (outletId, params = {}) => ({
  headers: {
    Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
    'X-Active-Outlet-Id': localStorage.getItem('activeOutletId') || ''
  },
  params: { outletId: outletId || undefined, ...params }
});

export const DIST_API = '/api/distribusi-nota';

export const fmtQty = (n) => Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });

export const fmtDateTime = (v) => {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
};

/** Keterangan cara item diterima. */
export const RECEIVE_MODE_LABEL = {
  qc: 'QC Penerimaan',
  frontliner: 'QC Penerimaan + Frontliner',
  akhir: 'QC Akhir',
  tanpa_qc: 'Diterima',
  dilewati: 'Diterima (sudah diproses)',
  otomatis: 'Diterima (data lama)'
};

/** Baja un PDF del API y lo entrega como descarga (usa el nombre del Content-Disposition). */
export async function descargarPdf(path: string, fallbackName: string, errorMsg: string): Promise<void> {
  const { getApiUrl } = await import('./client');
  const API_URL = getApiUrl();
  const token = localStorage.getItem('access_token');

  const response = await fetch(`${API_URL}${path}`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });

  if (!response.ok) {
    let detalle = '';
    try {
      const data = await response.json();
      if (data && typeof data.error === 'string') detalle = data.error;
    } catch {
      /* sin cuerpo JSON */
    }
    throw new Error(detalle || errorMsg);
  }

  const contentDisposition = response.headers.get('Content-Disposition');
  let filename = fallbackName;
  const filenameMatch = contentDisposition?.match(/filename="?([^";]+)"?/);
  if (filenameMatch?.[1]) filename = filenameMatch[1];

  const blob = await response.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

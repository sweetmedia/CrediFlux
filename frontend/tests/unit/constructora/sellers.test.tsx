process.env.TZ = 'America/Santo_Domingo';

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { Commission, Lead, Sale, Seller } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ downloadFile: vi.fn(), openPdf: vi.fn(), downloadPdf: vi.fn() }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    listSellers: vi.fn(), putSeller: vi.fn(), uploadSellerPhoto: vi.fn(), deleteSellerPhoto: vi.fn(), listSales: vi.fn(), listCommissions: vi.fn(), commissionsSummary: vi.fn(), listLeads: vi.fn(),
    commissionReceiptPdfUrl: (id: string) => `/api/constructora/commissions/${id}/receipt.pdf`,
  },
}));

import SellerDetailPage from '@/app/constructora/sellers/[id]/page';
import SellersPage from '@/app/constructora/sellers/page';
import { constructoraAPI } from '@/lib/api/constructora';

const api = vi.mocked(constructoraAPI);
const ALL = ['constructora.sales.view', 'constructora.settings', 'constructora.commissions.view', 'constructora.leads.view', 'team.create'];
const EMPTY = { photo: null, id_type: '', id_number: '', phone: '', address: '', bank_name: '', bank_account_type: '', bank_account_number: '' } as const;

const seller = (over: Partial<Seller> = {}): Seller => ({
  id: 7, name: 'Carlos Tejada', kind: 'oficina', active_sales: 2, has_profile: false, is_active: true, notes: '',
  email: 'carlos@martinsa.test', ...EMPTY, ...over,
});
const ana = seller({
  id: 9, name: 'Ana Externa', kind: 'externo', has_profile: true, notes: 'Corredora', email: 'ana@corredores.test',
  id_type: 'cedula', id_number: '03101234567', phone: '809-555-0101', address: 'Calle 5 #12', bank_name: 'Banco Popular',
  bank_account_type: 'ahorros', bank_account_number: '790123456',
});
const paged = <T,>(results: T[]) => ({ count: results.length, next: null, previous: null, results });
const sale = (): Sale => {
  const { items: _i, payments: _p, commission: _c, notify_buyer: _n, ...row } = canonSale();
  return row as Sale;
};
const commission = { id: 'c1', sale: 's1', sale_number: 'VT-2025-0042', seller: 9, seller_name: 'Ana Externa', seller_kind: 'externo', customer_name: 'Laura Méndez', project_name: 'Gabriel III', unit_label: 'Edificio 3 · 302', base: '133894.00', kind: 'porcentaje', value: '2.00', amount: '2677.88', currency: 'USD', amount_edited: false, earned_on: 'al_firmar', status: 'pagada', earned_at: null, paid_at: '2026-12-13', paid_reference: '', paid_destination: 'banco', cancel_reason: '' } as unknown as Commission;
const lead = { id: 'l1', project: 'p1', project_name: 'Gabriel III', unit: null, unit_label: null, name: 'Pedro Prospecto', phone: '8095550000', email: '', message: '', source: 'web', origin: '', status: 'nuevo', assigned_to: 9, assigned_to_name: 'Ana Externa', sale: null, sale_number: null, contacted_at: null, discard_reason: '', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' } as unknown as Lead;
const summary = [{ seller: 9, seller_name: 'Ana Externa', seller_kind: 'externo', currency: 'USD', pendiente: { count: 0, amount: '0.00' }, ganada: { count: 1, amount: '1500.00' }, pagada: { count: 1, amount: '2677.88' } }];

const list = () => renderWithQuery(<MemoryRouter initialEntries={['/constructora/sellers']}><SellersPage /></MemoryRouter>);
const detail = (id = 9) => renderWithQuery(
  <MemoryRouter initialEntries={[`/constructora/sellers/${id}`]}>
    <Routes><Route path="/constructora/sellers/:id" element={<SellerDetailPage />} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  auth.current = authValue({ permissions: ALL });
  api.listSellers.mockResolvedValue([seller(), ana] as never);
  api.putSeller.mockResolvedValue(seller() as never);
  api.listSales.mockResolvedValue(paged([sale()]) as never);
  api.listCommissions.mockResolvedValue(paged([commission]) as never);
  api.commissionsSummary.mockResolvedValue(summary as never);
  api.listLeads.mockResolvedValue(paged([lead]) as never);
});

describe('Vendedores — lista', () => {
  it('sin constructora.sales.view muestra el aviso y no llama a la API', async () => {
    auth.current = authValue({ permissions: [] });
    list();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.listSellers).not.toHaveBeenCalled();
  });

  it('lista los vendedores con tipo, documento y lo que se les debe; el nombre lleva a su ficha', async () => {
    list();
    const fila = (await screen.findByText('Ana Externa')).closest('tr') as HTMLElement;
    expect(screen.getByRole('link', { name: 'Ana Externa' })).toHaveAttribute('href', '/constructora/sellers/9');
    expect(within(fila).getByText('03101234567')).toBeInTheDocument();
    await waitFor(() => expect(within(fila).getByText(/1,500\.00/)).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Agregar vendedor' })).toHaveAttribute('href', '/users/new');
  });

  it('sin constructora.settings no hay documento, teléfono ni «Editar ficha»; sin team.create no hay «Agregar vendedor»', async () => {
    auth.current = authValue({ permissions: ['constructora.sales.view'] });
    list();
    await screen.findByText('Ana Externa');
    expect(screen.queryByRole('columnheader', { name: /Documento/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Agregar vendedor' })).not.toBeInTheDocument();
    expect(api.commissionsSummary).not.toHaveBeenCalled();
  });

  it('«Editar ficha» guarda la ficha completa con PUT', async () => {
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Carlos Tejada' }));
    const dialog = await screen.findByRole('dialog');
    const fill = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fill('Tipo', 'externo');
    fill('Documento', 'cedula');
    fill('Número de documento', ' 031-0123456-7 ');
    fill('Teléfono', '809-555-0101');
    expect(within(dialog).getByLabelText('Correo')).toHaveValue('carlos@martinsa.test');
    fill('Correo', 'ventas@corredor.do');
    fill('Dirección', 'Calle 5 #12, Santiago');
    fill('Banco', 'Banco Popular');
    fill('Tipo de cuenta', 'ahorros');
    fill('Número de cuenta', '790123456');
    fill('Notas', 'Corredor independiente');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(api.putSeller).toHaveBeenCalledWith(7, {
      kind: 'externo', notes: 'Corredor independiente', email: 'ventas@corredor.do', id_type: 'cedula', id_number: '031-0123456-7', phone: '809-555-0101',
      address: 'Calle 5 #12, Santiago', bank_name: 'Banco Popular', bank_account_type: 'ahorros', bank_account_number: '790123456',
    }));
  });

  it('la foto de perfil se sube al elegirla, se valida antes y se puede quitar', async () => {
    api.uploadSellerPhoto.mockResolvedValue(seller({ photo: 'http://x/foto.png' }) as never);
    api.deleteSellerPhoto.mockResolvedValue(seller() as never);
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Carlos Tejada' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('Foto de perfil del vendedor');
    expect(within(dialog).queryByRole('button', { name: 'Quitar foto' })).toBeNull();

    fireEvent.change(input, { target: { files: [new File(['x'], 'foto.gif', { type: 'image/gif' })] } });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('La foto debe ser un archivo');
    expect(api.uploadSellerPhoto).not.toHaveBeenCalled();

    const foto = new File(['x'], 'foto.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [foto] } });
    await waitFor(() => expect(api.uploadSellerPhoto).toHaveBeenCalledWith(7, foto));
    expect(await within(dialog).findByRole('button', { name: 'Cambiar foto' })).toBeInTheDocument();
    expect(dialog.querySelector('img')).toHaveAttribute('src', 'http://x/foto.png');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar foto' }));
    await waitFor(() => expect(api.deleteSellerPhoto).toHaveBeenCalledWith(7));
    expect(await within(dialog).findByRole('button', { name: 'Subir foto' })).toBeInTheDocument();
  });

  it('un 400 de un campo se ve en el diálogo', async () => {
    api.putSeller.mockRejectedValue({ response: { status: 400, data: { id_number: ['La cédula lleva 11 dígitos.'] } } });
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Carlos Tejada' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    expect(await within(dialog).findByText('La cédula lleva 11 dígitos.')).toBeInTheDocument();
  });
});

describe('Vendedores — ficha', () => {
  it('muestra la ficha, sus ventas, sus comisiones y sus prospectos, pedidos por vendedor', async () => {
    detail();
    expect(await screen.findByRole('heading', { level: 1, name: /Ana Externa/ })).toBeInTheDocument();
    const ficha = screen.getByRole('region', { name: 'Ficha' });
    expect(within(ficha).getByText('03101234567')).toBeInTheDocument();
    expect(within(ficha).getByText('790123456')).toBeInTheDocument();
    expect(await screen.findByText('Pedro Prospecto')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Comprobante/ })).toBeInTheDocument();
    expect(api.listSales).toHaveBeenCalledWith(expect.objectContaining({ seller: 9 }));
    expect(api.listCommissions).toHaveBeenCalledWith(expect.objectContaining({ seller: 9 }));
    expect(api.listLeads).toHaveBeenCalledWith(expect.objectContaining({ assigned_to: 9 }));
    expect(screen.getByRole('link', { name: 'Gestionar en Comisiones' })).toHaveAttribute('href', '/constructora/commissions?seller=9');
  });

  it('sin permisos de comisiones, prospectos ni ajustes sólo quedan las ventas y la ficha básica', async () => {
    auth.current = authValue({ permissions: ['constructora.sales.view'] });
    detail();
    await screen.findByRole('heading', { level: 1, name: /Ana Externa/ });
    expect(screen.queryByRole('region', { name: /Comisiones/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Prospectos/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar ficha' })).not.toBeInTheDocument();
    expect(api.listCommissions).not.toHaveBeenCalled();
    expect(api.listLeads).not.toHaveBeenCalled();
  });

  it('un id que no es del equipo lo dice', async () => {
    detail(999);
    expect(await screen.findByText('El vendedor no existe o ya no está en el equipo.')).toBeInTheDocument();
    expect(api.listSales).not.toHaveBeenCalled();
  });
});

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
vi.mock('@/lib/api/users', () => ({ usersAPI: { createTeamMember: vi.fn() } }));
vi.mock('@/lib/api/roles', () => ({ rolesAPI: { list: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    listSellers: vi.fn(), putSeller: vi.fn(), createSeller: vi.fn(), sellerCandidates: vi.fn(), uploadSellerPhoto: vi.fn(), deleteSellerPhoto: vi.fn(), listSales: vi.fn(), listCommissions: vi.fn(), commissionsSummary: vi.fn(), listLeads: vi.fn(),
    commissionReceiptPdfUrl: (id: string, formato?: string) => `/api/constructora/commissions/${id}/receipt.pdf${formato ? `?formato=${formato}` : ''}`,
  },
}));

import SellerDetailPage from '@/app/constructora/sellers/[id]/page';
import SellersPage from '@/app/constructora/sellers/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { rolesAPI } from '@/lib/api/roles';
import { usersAPI } from '@/lib/api/users';

const api = vi.mocked(constructoraAPI);
const ALL = ['constructora.sales.view', 'constructora.settings', 'constructora.commissions.view', 'constructora.leads.view', 'team.create', 'team.assign_roles'];
const EMPTY = { photo: null, id_type: '', id_number: '', phone: '', address: '', bank_name: '', bank_account_type: '', bank_account_number: '' } as const;

const seller = (over: Partial<Seller> = {}): Seller => ({
  id: 's7', user: 7, name: 'Carlos Tejada', kind: 'oficina', active_sales: 2, has_access: true, is_active: true, is_selling: true, notes: '',
  email: 'carlos@martinsa.test', ...EMPTY, ...over,
});
const ana = seller({
  id: 's9', user: 9, name: 'Ana Externa', kind: 'externo', notes: 'Corredora', email: 'ana@corredores.test',
  id_type: 'cedula', id_number: '03101234567', phone: '809-555-0101', address: 'Calle 5 #12', bank_name: 'Banco Popular',
  bank_account_type: 'ahorros', bank_account_number: '790123456',
});
const paged = <T,>(results: T[]) => ({ count: results.length, next: null, previous: null, results });
const sale = (): Sale => {
  const { items: _i, payments: _p, commission: _c, notify_buyer: _n, ...row } = canonSale();
  return row as Sale;
};
const commission = { id: 'c1', sale: 's1', sale_number: 'VT-2025-0042', seller: 's9', seller_name: 'Ana Externa', seller_kind: 'externo', customer_name: 'Laura Méndez', project_name: 'Gabriel III', unit: 'u302', project: 'p1', unit_label: 'Edificio 3 · 302', base: '133894.00', kind: 'porcentaje', value: '2.00', amount: '2677.88', currency: 'USD', amount_edited: false, earned_on: 'al_firmar', status: 'pagada', earned_at: null, paid_at: '2026-12-13', paid_reference: '', paid_destination: 'banco', cancel_reason: '' } as unknown as Commission;
const lead = { id: 'l1', project: 'p1', project_name: 'Gabriel III', unit: null, unit_label: null, name: 'Pedro Prospecto', phone: '8095550000', email: '', message: '', source: 'web', origin: '', status: 'nuevo', assigned_to: 9, assigned_to_name: 'Ana Externa', sale: null, sale_number: null, contacted_at: null, discard_reason: '', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' } as unknown as Lead;
const summary = [{ seller: 's9', seller_name: 'Ana Externa', seller_kind: 'externo', currency: 'USD', pendiente: { count: 0, amount: '0.00' }, ganada: { count: 1, amount: '1500.00' }, pagada: { count: 1, amount: '2677.88' } }];

const list = () => renderWithQuery(<MemoryRouter initialEntries={['/constructora/sellers']}><SellersPage /></MemoryRouter>);
const luna = seller({ id: 's5', user: null, has_access: false, name: 'Corredora Luna', kind: 'externo', email: '' });
const detail = (id = 's9') => renderWithQuery(
  <MemoryRouter initialEntries={[`/constructora/sellers/${id}`]}>
    <Routes><Route path="/constructora/sellers/:id" element={<SellerDetailPage />} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  auth.current = authValue({ permissions: ALL });
  const rol = (key: string, name: string, permissions: string[]) => ({ key, name, description: '', is_system: true, permissions, default_permissions: permissions, is_modified: false, user_count: 0 });
  vi.mocked(rolesAPI.list).mockResolvedValue([
    rol('admin', 'Administrador', ALL), rol('manager', 'Gerente', ['loans.approve']), rol('viewer', 'Sólo lectura', []),
    rol('vendedor', 'Vendedor', ['constructora.sales.view']),
  ]);
  api.listSellers.mockResolvedValue([seller(), ana] as never);
  api.putSeller.mockResolvedValue(seller() as never);
  api.createSeller.mockResolvedValue(luna as never);
  api.sellerCandidates.mockResolvedValue([{ id: 12, name: 'Yuli Díaz', email: 'yuli@martinsa.test' }] as never);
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
    expect(screen.getByRole('link', { name: 'Ana Externa' })).toHaveAttribute('href', '/constructora/sellers/s9');
    expect(within(fila).getByText('03101234567')).toBeInTheDocument();
    await waitFor(() => expect(within(fila).getByText(/1,500\.00/)).toBeInTheDocument());
    expect(within(fila).queryByText('no entra al sistema')).toBeNull();
    expect(screen.getByRole('button', { name: 'Agregar vendedor' })).toBeInTheDocument();
  });

  it('sin constructora.settings no hay documento, teléfono, «Editar ficha» ni «Agregar vendedor»', async () => {
    auth.current = authValue({ permissions: ['constructora.sales.view'] });
    list();
    await screen.findByText('Ana Externa');
    expect(screen.queryByRole('columnheader', { name: /Documento/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Agregar vendedor' })).not.toBeInTheDocument();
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
    expect(within(dialog).getByLabelText('Correo de contacto')).toHaveValue('carlos@martinsa.test');
    fill('Correo de contacto', 'ventas@corredor.do');
    expect(within(dialog).queryByLabelText('Nombre completo')).toBeNull(); // con usuario, el nombre va por Equipo
    expect(api.sellerCandidates).not.toHaveBeenCalled();
    fill('Dirección', 'Calle 5 #12, Santiago');
    fill('Banco', 'Banco Popular');
    fill('Tipo de cuenta', 'ahorros');
    fill('Número de cuenta', '790123456');
    fill('Notas', 'Corredor independiente');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(api.putSeller).toHaveBeenCalledWith('s7', {
      name: '', is_active: true, kind: 'externo', notes: 'Corredor independiente', email: 'ventas@corredor.do', id_type: 'cedula', id_number: '031-0123456-7', phone: '809-555-0101',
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
    await waitFor(() => expect(api.uploadSellerPhoto).toHaveBeenCalledWith('s7', foto));
    expect(await within(dialog).findByRole('button', { name: 'Cambiar foto' })).toBeInTheDocument();
    expect(dialog.querySelector('img')).toHaveAttribute('src', 'http://x/foto.png');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar foto' }));
    await waitFor(() => expect(api.deleteSellerPhoto).toHaveBeenCalledWith('s7'));
    expect(await within(dialog).findByRole('button', { name: 'Subir foto' })).toBeInTheDocument();
  });

  it('«Agregar vendedor»: alguien que no entra al sistema se crea sólo con su nombre y su ficha', async () => {
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: /No entra al sistema/ })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    expect(await within(dialog).findByText('Escribe el nombre del vendedor.')).toBeInTheDocument();
    expect(api.createSeller).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Nombre completo'), { target: { value: ' Corredora Luna ' } });
    fireEvent.change(within(dialog).getByLabelText('Teléfono'), { target: { value: '809-555-0199' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    await waitFor(() => expect(api.createSeller).toHaveBeenCalledWith({
      name: 'Corredora Luna', is_active: true, kind: 'externo', notes: '', email: '', id_type: '', id_number: '',
      phone: '809-555-0199', address: '', bank_name: '', bank_account_type: '', bank_account_number: '',
    }));
    expect(usersAPI.createTeamMember).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('«Agregar vendedor»: alguien que ya es del equipo se elige de los que aún no son vendedores', async () => {
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Ya es del equipo/ }));
    expect(within(dialog).queryByLabelText('Nombre completo')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    expect(await within(dialog).findByText('Elige a la persona del equipo.')).toBeInTheDocument();
    await within(dialog).findByRole('option', { name: 'Yuli Díaz · yuli@martinsa.test' });
    fireEvent.change(within(dialog).getByLabelText('Persona del equipo'), { target: { value: '12' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    await waitFor(() => expect(api.createSeller).toHaveBeenCalledWith(expect.objectContaining({ user: 12, name: '' })));
  });

  it('«Agregar vendedor»: crearle un usuario lo da de alta en Equipo y luego como vendedor', async () => {
    vi.mocked(usersAPI.createTeamMember).mockResolvedValue({ id: 31 } as never);
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Crearle un usuario/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    expect(await within(dialog).findByText('La clave lleva al menos 8 caracteres.')).toBeInTheDocument();
    expect(usersAPI.createTeamMember).not.toHaveBeenCalled();

    const fill = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fill('Nombre', 'Marleny');
    fill('Apellido', 'Peña');
    fill('Correo de acceso', 'marleny@martinsa.test');
    fill('Clave', 'una-clave-larga');
    // Los roles salen de Equipo: no se ofrece «admin» ni uno con permisos que quien da de alta no tiene.
    const rol = within(dialog).getByLabelText('Rol en el sistema');
    await waitFor(() => expect(rol).toHaveValue('viewer'));
    expect(within(rol).getAllByRole('option').map((o) => o.textContent)).toEqual(['Elige un rol', 'Sólo lectura', 'Vendedor']);
    fill('Rol en el sistema', 'vendedor');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    await waitFor(() => expect(usersAPI.createTeamMember).toHaveBeenCalledWith({
      first_name: 'Marleny', last_name: 'Peña', email: 'marleny@martinsa.test', password: 'una-clave-larga', role: 'vendedor',
    }));
    await waitFor(() => expect(api.createSeller).toHaveBeenCalledWith(expect.objectContaining({ user: 31, name: '' })));
  });

  it('sin permiso de asignar roles no se elige rol: el usuario entra como «Sólo lectura»', async () => {
    auth.current = authValue({ permissions: ALL.filter((c) => c !== 'team.assign_roles') });
    vi.mocked(usersAPI.createTeamMember).mockResolvedValue({ id: 31 } as never);
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Crearle un usuario/ }));
    expect(within(dialog).queryByLabelText('Rol en el sistema')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Entra como «Sólo lectura»/)).toBeInTheDocument();
    const fill = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fill('Nombre', 'Marleny');
    fill('Apellido', 'Peña');
    fill('Correo de acceso', 'marleny@martinsa.test');
    fill('Clave', 'una-clave-larga');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    await waitFor(() => expect(usersAPI.createTeamMember).toHaveBeenCalledWith({
      first_name: 'Marleny', last_name: 'Peña', email: 'marleny@martinsa.test', password: 'una-clave-larga',
    }));
    expect(rolesAPI.list).not.toHaveBeenCalled();
  });

  it('si el usuario se crea pero la ficha falla, queda elegido en «Ya es del equipo» y no se crea dos veces', async () => {
    vi.mocked(usersAPI.createTeamMember).mockResolvedValue({ id: 31 } as never);
    api.createSeller.mockRejectedValueOnce({ response: { status: 400, data: { id_number: ['La cédula lleva 11 dígitos.'] } } });
    api.sellerCandidates.mockResolvedValue([{ id: 31, name: 'Marleny Peña', email: 'marleny@martinsa.test' }] as never);
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Crearle un usuario/ }));
    const fill = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fill('Nombre', 'Marleny');
    fill('Apellido', 'Peña');
    fill('Correo de acceso', 'marleny@martinsa.test');
    fill('Clave', 'una-clave-larga');
    await waitFor(() => expect(within(dialog).getByLabelText('Rol en el sistema')).toHaveValue('viewer'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    expect(await within(dialog).findByText('La cédula lleva 11 dígitos.')).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Ya es del equipo/ })).toBeChecked();
    await waitFor(() => expect(within(dialog).getByLabelText('Persona del equipo')).toHaveValue('31'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    await waitFor(() => expect(api.createSeller).toHaveBeenCalledTimes(2));
    expect(usersAPI.createTeamMember).toHaveBeenCalledTimes(1);
  });

  it('un correo de acceso repetido se ve en su campo y no se crea el vendedor', async () => {
    vi.mocked(usersAPI.createTeamMember).mockRejectedValue({ response: { status: 400, data: { email: ['Ya existe un usuario con ese correo.'] } } });
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Crearle un usuario/ }));
    const fill = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    fill('Nombre', 'Marleny');
    fill('Apellido', 'Peña');
    fill('Correo de acceso', 'carlos@martinsa.test');
    fill('Clave', 'una-clave-larga');
    await waitFor(() => expect(within(dialog).getByLabelText('Rol en el sistema')).toHaveValue('viewer'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar vendedor' }));
    expect(await within(dialog).findByText('Ya existe un usuario con ese correo.')).toBeInTheDocument();
    expect(api.createSeller).not.toHaveBeenCalled();
  });

  it('sin team.create no se ofrece crearle un usuario', async () => {
    auth.current = authValue({ permissions: ALL.filter((p) => p !== 'team.create') });
    list();
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar vendedor' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('radio', { name: /Crearle un usuario/ })).toBeNull();
    expect(within(dialog).getAllByRole('radio')).toHaveLength(2);
  });

  it('a un vendedor que no entra al sistema se le cambia el nombre, se le da de baja o se le enlaza un usuario', async () => {
    api.listSellers.mockResolvedValue([luna] as never);
    list();
    expect(await screen.findByText('no entra al sistema')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Corredora Luna' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Nombre completo')).toHaveValue('Corredora Luna');
    fireEvent.change(within(dialog).getByLabelText('Nombre completo'), { target: { value: 'Luna Pérez' } });
    fireEvent.click(within(dialog).getByLabelText(/Sigue vendiendo/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(api.putSeller).toHaveBeenCalledWith('s5', expect.objectContaining({ name: 'Luna Pérez', is_active: false })));
    expect(api.putSeller.mock.calls[0][1]).not.toHaveProperty('user');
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
    expect(await screen.findByRole('button', { name: 'Comprobante' })).toBeInTheDocument();
    expect(api.listSales).toHaveBeenCalledWith(expect.objectContaining({ seller: 's9' }));
    expect(api.listCommissions).toHaveBeenCalledWith(expect.objectContaining({ seller: 's9' }));
    expect(api.listLeads).toHaveBeenCalledWith(expect.objectContaining({ assigned_to: 9 }));
    expect(screen.getByRole('link', { name: 'Gestionar en Comisiones' })).toHaveAttribute('href', '/constructora/commissions?seller=s9');
  });

  it('proyecto y unidad van en una sola celda, cada uno con enlace a su detalle; sin las columnas del vendedor', async () => {
    auth.current = authValue({ permissions: [...ALL, 'constructora.projects.view'] });
    detail();
    const ventas = await within(await screen.findByRole('region', { name: /Ventas/ })).findByRole('table');
    expect(within(ventas).getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual(
      ['Venta', 'Proyecto / unidad', 'Precio', 'Pagado', 'Pendiente', 'Estado'],
    );
    const s = sale();
    expect(within(ventas).getByRole('link', { name: s.project_name })).toHaveAttribute('href', `/constructora/projects/${s.project}`);
    expect(within(ventas).getByRole('link', { name: `${s.building_name} · ${s.unit_number}` })).toHaveAttribute('href', `/constructora/projects/${s.project}?unit=${s.unit}`);
    expect(within(ventas).getByRole('link', { name: s.customer_name })).toHaveAttribute('href', `/constructora/sales/${s.id}`);

    const comisiones = await within(await screen.findByRole('region', { name: /Comisiones/ })).findByRole('table');
    await within(comisiones).findByText('VT-2025-0042');
    const heads = within(comisiones).getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(heads).not.toContain('Vendedor');
    expect(heads).not.toContain('Tipo');
    expect(heads).not.toContain('Regla');
    expect(within(comisiones).getByRole('link', { name: 'Gabriel III' })).toHaveAttribute('href', '/constructora/projects/p1');
    expect(within(comisiones).getByRole('link', { name: 'Edificio 3 · 302' })).toHaveAttribute('href', '/constructora/projects/p1?unit=u302');
  });

  it('sin constructora.projects.view el proyecto y la unidad son sólo texto', async () => {
    detail();
    const ventas = await within(await screen.findByRole('region', { name: /Ventas/ })).findByRole('table');
    const s = sale();
    expect(within(ventas).getByText(s.project_name)).toBeInTheDocument();
    expect(within(ventas).queryByRole('link', { name: s.project_name })).toBeNull();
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

  it('un vendedor que no entra al sistema no tiene prospectos asignados y lo dice su ficha', async () => {
    api.listSellers.mockResolvedValue([luna] as never);
    detail('s5');
    expect(await screen.findByRole('heading', { level: 1, name: /Corredora Luna/ })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Ficha' })).getByText('No entra al sistema')).toBeInTheDocument();
    await waitFor(() => expect(api.listSales).toHaveBeenCalledWith(expect.objectContaining({ seller: 's5' })));
    expect(screen.queryByRole('region', { name: /Prospectos/ })).not.toBeInTheDocument();
    expect(api.listLeads).not.toHaveBeenCalled();
  });

  it('un id que no es de ningún vendedor lo dice', async () => {
    detail('nadie');
    expect(await screen.findByText('El vendedor no existe.')).toBeInTheDocument();
    expect(api.listSales).not.toHaveBeenCalled();
  });
});

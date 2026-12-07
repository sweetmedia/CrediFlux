import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQuery } from './helpers';
import type { Project, ProjectPhoto } from '@/types/constructora';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    uploadProjectPhoto: vi.fn(), updateProjectPhoto: vi.fn(), deleteProjectPhoto: vi.fn(), reorderProjectPhotos: vi.fn(),
  },
}));

import { ProjectGallery } from '@/components/constructora/ProjectGallery';
import { constructoraAPI } from '@/lib/api/constructora';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);

const photo = (n: number, caption = ''): ProjectPhoto => ({ id: `ph${n}`, url: `https://media.test/p${n}.jpg?sig=x`, caption, order: n - 1 });
const project = (photos: ProjectPhoto[]): Project => ({ id: 'p1', name: 'Torre La Palma', photos } as Project);
const show = (photos: ProjectPhoto[], canManage = true) => renderWithQuery(<ProjectGallery project={project(photos)} canManage={canManage} />);
const axiosError = (status: number, data: unknown) => ({ response: { status, data } });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Galería del proyecto', () => {
  it('pinta las fotos en orden, con texto alternativo en español y «Portada» sólo en la primera', () => {
    show([photo(2, 'Fachada'), photo(1)].map((p, i) => ({ ...p, order: i === 0 ? 1 : 0 })), false);
    const imgs = screen.getAllByRole('img');
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual(['https://media.test/p1.jpg?sig=x', 'https://media.test/p2.jpg?sig=x']);
    expect(imgs[0]).toHaveAttribute('alt', 'Foto 1 de Torre La Palma');
    expect(imgs[1]).toHaveAttribute('alt', 'Fachada — Torre La Palma');
    expect(screen.getAllByText('Portada')).toHaveLength(1);
    expect(screen.getByText('Fachada')).toBeInTheDocument();
  });

  it('sin projects.manage no hay botones; sin fotos tampoco se dibuja la sección', () => {
    const first = show([photo(1)], false);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    first.unmount();
    const { container } = show([], false);
    expect(container).toBeEmptyDOMElement();
  });

  it('«Bajar» manda el orden nuevo completo; la primera no sube y la última no baja', async () => {
    api.reorderProjectPhotos.mockResolvedValue([] as never);
    show([photo(1, 'A'), photo(2, 'B'), photo(3, 'C')]);
    expect(screen.getByRole('button', { name: 'Subir A una posición' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Bajar C una posición' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Bajar A una posición' }));
    await waitFor(() => expect(api.reorderProjectPhotos).toHaveBeenCalledWith('p1', ['ph2', 'ph1', 'ph3']));
    fireEvent.click(screen.getByRole('button', { name: 'Subir C una posición' }));
    await waitFor(() => expect(api.reorderProjectPhotos).toHaveBeenLastCalledWith('p1', ['ph1', 'ph3', 'ph2']));
  });

  it('un orden rechazado se explica en español', async () => {
    api.reorderProjectPhotos.mockRejectedValue(axiosError(400, { detail: 'x', code: 'orden_invalido' }));
    show([photo(1), photo(2)]);
    fireEvent.click(screen.getByRole('button', { name: 'Bajar foto 1 una posición' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/orden de las fotos/)));
  });

  it('sube una foto válida y rechaza en el cliente la que no sirve', async () => {
    api.uploadProjectPhoto.mockResolvedValue(photo(2) as never);
    show([photo(1)]);
    const input = screen.getByLabelText('Elegir foto para la galería');
    fireEvent.change(input, { target: { files: [new File(['x'], 'plano.pdf')] } });
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/png, jpg, jpeg, webp/));
    expect(api.uploadProjectPhoto).not.toHaveBeenCalled();
    const ok = new File(['x'], 'fachada.jpg', { type: 'image/jpeg' });
    fireEvent.change(input, { target: { files: [ok] } });
    await waitFor(() => expect(api.uploadProjectPhoto).toHaveBeenCalledWith('p1', ok));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Foto agregada'));
  });

  it('con 12 fotos no se puede subir otra; un 400 demasiadas_fotos se explica', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => photo(i + 1));
    const first = show(twelve);
    expect(screen.getByRole('button', { name: 'Subir foto' })).toBeDisabled();
    first.unmount();
    api.uploadProjectPhoto.mockRejectedValue(axiosError(400, { detail: 'x', code: 'demasiadas_fotos' }));
    show([photo(1)]);
    fireEvent.change(screen.getByLabelText('Elegir foto para la galería'), { target: { files: [new File(['x'], 'a.png')] } });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/máximo 12 fotos/)));
  });

  it('el pie se guarda al salir del campo sólo si cambió', async () => {
    api.updateProjectPhoto.mockResolvedValue(photo(1, 'Fachada') as never);
    show([photo(1, 'Vieja')]);
    const caption = screen.getByLabelText('Pie de foto de Vieja');
    fireEvent.blur(caption);
    expect(api.updateProjectPhoto).not.toHaveBeenCalled();
    fireEvent.change(caption, { target: { value: 'Fachada ' } });
    fireEvent.blur(caption);
    await waitFor(() => expect(api.updateProjectPhoto).toHaveBeenCalledWith('p1', 'ph1', 'Fachada'));
  });

  it('quitar pide confirmación y borra la foto', async () => {
    api.deleteProjectPhoto.mockResolvedValue(undefined as never);
    show([photo(1, 'A'), photo(2, 'B')]);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar B' }));
    expect(api.deleteProjectPhoto).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Quitar foto' }));
    await waitFor(() => expect(api.deleteProjectPhoto).toHaveBeenCalledWith('p1', 'ph2'));
  });

  it('Enter y luego blur mandan un solo PATCH', async () => {
    api.updateProjectPhoto.mockResolvedValue(photo(1, 'Nueva') as never);
    show([photo(1, 'Vieja')]);
    const caption = screen.getByLabelText('Pie de foto de Vieja');
    fireEvent.change(caption, { target: { value: 'Nueva' } });
    fireEvent.keyDown(caption, { key: 'Enter' });
    await waitFor(() => expect(api.updateProjectPhoto).toHaveBeenCalledTimes(1));
    fireEvent.blur(caption);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.updateProjectPhoto).toHaveBeenCalledTimes(1);
  });

  it('una imagen que no carga (URL caducada) se cambia por un recuadro con su texto', () => {
    show([photo(1, 'Fachada')], false);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('img', { name: 'Fachada — Torre La Palma' }).tagName).toBe('DIV');
  });
});

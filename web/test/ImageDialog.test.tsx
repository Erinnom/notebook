/**
 * Test du dialogue « Image » (jsdom) : les deux voies d'insertion.
 * - fichier : uploadAsset (mocké) → insertion `![<nom>](asset:<id>)` ;
 * - URL : champ texte → insertion `![<alt>](<url>)`.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ImageDialog } from '../src/components/ImageDialog';
import { api } from '../src/api';

vi.mock('../src/api', () => ({
  api: {
    uploadAsset: vi.fn(),
    fetchAssetImage: vi.fn(),
    assetUrl: (assetId: string) => `/api/assets/${assetId}`,
  },
}));

describe('ImageDialog', () => {
  it('fichier : upload → insertion ![nom](asset:<id>) au curseur', async () => {
    vi.mocked(api.uploadAsset).mockResolvedValue({
      id: 'c3d4e5f6',
      filename: 'ma-photo.png',
      mime: 'image/png',
      byteSize: 12,
    });
    vi.mocked(api.fetchAssetImage).mockResolvedValue(new Blob([new Uint8Array([1])], { type: 'image/png' }));

    const onInsert = vi.fn();
    render(<ImageDialog documentId="doc-1" onClose={() => undefined} onInsert={onInsert} />);

    const input = screen.getByTestId('image-file-input') as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], 'ma-photo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(onInsert).toHaveBeenCalledWith('![ma-photo](asset:c3d4e5f6)'));
    expect(api.uploadAsset).toHaveBeenCalledWith('doc-1', file, { shareToken: undefined });
  });

  it('fichier invité : le jeton de partage accompagne l’upload', async () => {
    vi.mocked(api.uploadAsset).mockResolvedValue({
      id: 'a1',
      filename: 'x.png',
      mime: 'image/png',
      byteSize: 3,
    });
    vi.mocked(api.fetchAssetImage).mockResolvedValue(new Blob([new Uint8Array([1])]));

    const onInsert = vi.fn();
    render(
      <ImageDialog documentId="doc-1" shareToken="jeton43" onClose={() => undefined} onInsert={onInsert} />,
    );
    const input = screen.getByTestId('image-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([1])], 'x.png')] } });
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith('![x](asset:a1)'));
    expect(api.uploadAsset).toHaveBeenCalledWith('doc-1', expect.any(File), { shareToken: 'jeton43' });
  });

  it('URL : insertion ![alt](<url>) puis fermeture', async () => {
    const onInsert = vi.fn();
    const onClose = vi.fn();
    render(<ImageDialog documentId="doc-1" onClose={onClose} onInsert={onInsert} />);

    fireEvent.change(screen.getByTestId('image-url-input'), {
      target: { value: 'https://example.org/schema.png' },
    });
    fireEvent.change(screen.getByTestId('image-alt-input'), { target: { value: 'Schema' } });
    fireEvent.click(screen.getByTestId('image-url-insert'));

    expect(onInsert).toHaveBeenCalledWith('![Schema](https://example.org/schema.png)');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('URL vide : message d’erreur, aucune insertion', () => {
    const onInsert = vi.fn();
    render(<ImageDialog documentId="doc-1" onClose={() => undefined} onInsert={onInsert} />);
    fireEvent.click(screen.getByTestId('image-url-insert'));
    expect(onInsert).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeDefined();
  });
});
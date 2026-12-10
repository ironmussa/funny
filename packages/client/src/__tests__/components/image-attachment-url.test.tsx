import { describe, expect, mock, setDefaultTimeout, test, vi } from 'bun:test';

import type { ImageAttachment } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { ImagePreviews } from '@/components/prompt-input/AttachmentPreviews';
import { UserMessageCard } from '@/components/thread/UserMessageCard';
import { imageAttachmentKey, imageAttachmentUrl } from '@/lib/image-attachment-url';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

setDefaultTimeout(60_000);

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

// A payload long enough that a key built from it is obvious.
const DATA = 'iVBORw0KGgo'.repeat(400);

function attachment(): ImageAttachment {
  return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: DATA } };
}

interface Fiber {
  key: string | null;
  return: Fiber | null;
}

/** The React key of the element `node` was rendered from (or of its nearest keyed owner). */
function reactKeyOf(node: Element): string | null {
  const entry = Object.entries(node).find(([k]) => k.startsWith('__reactFiber'));
  let fiber: Fiber | null = entry ? entry[1] : null;
  while (fiber) {
    if (fiber.key != null) return fiber.key;
    fiber = fiber.return;
  }
  return null;
}

describe('image attachment URLs', () => {
  test('the same attachment gives the URL built the first time', () => {
    const img = attachment();
    const first = imageAttachmentUrl(img);
    expect(first).toBe(`data:image/png;base64,${DATA}`);
    // Built once and cached per object: a second call does not rebuild the template.
    img.source.data = 'changed';
    expect(imageAttachmentUrl(img)).toBe(first);
    // Another object with the same payload gets its own entry.
    expect(imageAttachmentUrl(attachment())).toBe(first);
  });

  test('the key is short and never holds the base64 payload', () => {
    const key = imageAttachmentKey(attachment(), 0);
    expect(key).not.toContain(DATA);
    expect(key.length).toBeLessThan(64);
  });

  test('the prompt previews do not use the base64 payload as their key', () => {
    renderWithProviders(
      <ImagePreviews
        images={[attachment()]}
        loading={false}
        onPreview={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    const img = screen.getByAltText('Attachment 1');
    const key = reactKeyOf(img);
    expect(key).not.toBeNull();
    expect(key!).not.toContain(DATA);
  });

  test('a user message keeps its image list and keys across renders', () => {
    const images = [attachment()];
    const onImageClick = vi.fn();
    const { rerender } = renderWithProviders(
      <UserMessageCard content="hello" images={images} onImageClick={onImageClick} />,
    );
    const button = screen.getByLabelText('Open Attachment 1');
    expect(reactKeyOf(button)!).not.toContain(DATA);
    fireEvent.click(button);

    rerender(<UserMessageCard content="hello" images={images} onImageClick={onImageClick} />);
    fireEvent.click(screen.getByLabelText('Open Attachment 1'));

    expect(onImageClick).toHaveBeenCalledTimes(2);
    expect(onImageClick.mock.calls[1][0]).toBe(onImageClick.mock.calls[0][0]);
  });
});

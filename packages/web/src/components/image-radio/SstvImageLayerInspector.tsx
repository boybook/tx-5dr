import React from 'react';
import { Button, ButtonGroup, Label, Slider } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faRotateRight, faTrash } from '@fortawesome/free-solid-svg-icons';
import type { ImageComposerTransform } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';

import { SstvInspectorOverlay } from './SstvInspectorOverlay';
import { normalizeLayerRotation } from './sstvTextLayerGeometry';

type EditableImageTransform = Pick<ImageComposerTransform, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'fit' | 'crop' | 'flipX' | 'flipY'>;

export function SstvImageLayerInspector({
  transform,
  placement,
  isOpen,
  onOpenChange,
  shouldCloseOnInteractOutside,
  onChange,
  onFit,
  cropZoom,
  isCropping,
  onCropZoom,
  onToggleCrop,
  onFlipX,
  onFlipY,
  onDelete,
}: {
  transform: EditableImageTransform;
  placement: 'side' | 'bottom';
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  shouldCloseOnInteractOutside?: (element: Element) => boolean;
  onChange: (transform: EditableImageTransform) => void;
  onFit: (fit: EditableImageTransform['fit']) => void;
  cropZoom: number;
  isCropping: boolean;
  onCropZoom: (zoom: number) => void;
  onToggleCrop: () => void;
  onFlipX: () => void;
  onFlipY: () => void;
  onDelete?: () => void;
}) {
  const { t } = useTranslation('image');
  const content = (
    <div className="grid w-full min-w-0 gap-2">
      <ButtonGroup size="sm" variant="tertiary" fullWidth className="min-w-0">
        <Button className="min-w-0 flex-1 px-1" variant={transform.fit === 'cover' ? 'secondary' : undefined} onPress={() => onFit('cover')}><span className="truncate">{t('fill')}</span></Button>
        <Button className="min-w-0 flex-1 px-1" variant={transform.fit === 'contain' ? 'secondary' : undefined} onPress={() => onFit('contain')}><ButtonGroup.Separator /><span className="truncate">{t('fit')}</span></Button>
      </ButtonGroup>
      <div className="grid min-w-0 grid-cols-3 gap-2">
        <Button size="sm" variant={isCropping ? 'secondary' : 'tertiary'} className="min-w-0 px-1 text-xs" onPress={onToggleCrop}><span className="truncate">{t('crop')}</span></Button>
        <Button size="sm" variant="tertiary" className="min-w-0 px-1 text-xs" onPress={onFlipX}><span className="truncate">{t('flipHorizontal')}</span></Button>
        <Button size="sm" variant="tertiary" className="min-w-0 px-1 text-xs" onPress={onFlipY}><span className="truncate">{t('flipVertical')}</span></Button>
      </div>
      {isCropping ? (
        <Slider minValue={1} maxValue={4} step={0.1} value={cropZoom} onChange={(value) => onCropZoom(Number(value))}>
          <Label>{t('cropZoom')}</Label>
          <Slider.Output />
          <Slider.Track>
            <Slider.Fill />
            <Slider.Thumb />
          </Slider.Track>
        </Slider>
      ) : null}
      <Slider
        minValue={-180}
        maxValue={180}
        step={1}
        value={transform.rotation}
        onChange={(value) => onChange({ ...transform, rotation: normalizeLayerRotation(Number(value)) })}
        aria-label={t('rotation')}
      >
        <Label className="flex min-w-0 items-center"><FontAwesomeIcon icon={faRotateRight} /></Label>
        <Slider.Output>{Math.round(transform.rotation)}°</Slider.Output>
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      {onDelete ? (
        <div className="flex justify-end">
          <Button isIconOnly size="sm" variant="ghost" className="text-danger" onPress={onDelete} aria-label={t('deleteImage')} render={(props) => <button {...props} title={t('deleteImage')} />}>
            <FontAwesomeIcon icon={faTrash} />
          </Button>
        </div>
      ) : null}
    </div>
  );
  return (
    <SstvInspectorOverlay
      placement={placement}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      shouldCloseOnInteractOutside={shouldCloseOnInteractOutside}
      ariaLabel={t('image')}
      sheetBodyClassName="max-h-[60dvh]"
    >
      {content}
    </SstvInspectorOverlay>
  );
}

import React from 'react';
import { Button, ButtonGroup, Input, Label, Slider, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faAlignCenter, faAlignLeft, faAlignRight, faRotateRight, faTrash } from '@fortawesome/free-solid-svg-icons';
import type { ImageTemplateTextLayer } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';

import { InteractiveColorPicker } from '../settings/InteractiveColorPicker';
import { SstvInspectorOverlay } from './SstvInspectorOverlay';
import { normalizeLayerRotation, resizeTextLayerFont, rotateTextLayer } from './sstvTextLayerGeometry';

export function SstvTextLayerInspector({
  layer,
  placement,
  isOpen,
  onOpenChange,
  shouldCloseOnInteractOutside,
  canvasWidth,
  canvasHeight,
  onChange,
  onDelete,
}: {
  layer: ImageTemplateTextLayer;
  placement: 'side' | 'bottom';
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  shouldCloseOnInteractOutside?: (element: Element) => boolean;
  canvasWidth: number;
  canvasHeight: number;
  onChange: (layer: ImageTemplateTextLayer) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('image');
  const content = (
    <div className="grid w-full min-w-0 items-center gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 9rem), 1fr))' }}>
      <TextField value={layer.text} onChange={(text) => onChange({ ...layer, text })} fullWidth>
        <Label>{t('layerText')}</Label>
        <Input />
      </TextField>
      <InteractiveColorPicker
        value={layer.color}
        onChange={(color) => onChange({ ...layer, color })}
        label={t('fillColor')}
        buttonClassName="w-full min-w-0 justify-between"
        hideAlpha
      />
      <InteractiveColorPicker
        value={layer.strokeColor ?? '#000000'}
        onChange={(strokeColor) => onChange({ ...layer, strokeColor })}
        label={t('strokeColor')}
        buttonClassName="w-full min-w-0 justify-between"
        hideAlpha
      />
      <Slider
        minValue={0.02} maxValue={0.5} step={0.01} value={layer.fontSize}
        onChange={(value) => onChange(resizeTextLayerFont(layer, Number(value), canvasWidth, canvasHeight))}
      >
        <Label>{t('textSize')}</Label>
        <Slider.Output />
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      <Slider
        minValue={0} maxValue={0.5} step={0.01} value={layer.strokeWidth ?? 0.12}
        onChange={(value) => onChange({ ...layer, strokeWidth: Number(value) })}
      >
        <Label>{t('strokeWidth')}</Label>
        <Slider.Output />
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      <Slider
        minValue={-180} maxValue={180} step={1} value={layer.rotation ?? 0}
        onChange={(value) => onChange(rotateTextLayer(layer, normalizeLayerRotation(Number(value)), canvasWidth, canvasHeight))}
        aria-label="Rotation"
      >
        <Label className="flex min-w-0 items-center"><FontAwesomeIcon icon={faRotateRight} /></Label>
        <Slider.Output>{Math.round(layer.rotation ?? 0)}°</Slider.Output>
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <ButtonGroup size="sm" variant="tertiary" aria-label="Text alignment">
          {([
            ['left', faAlignLeft],
            ['center', faAlignCenter],
            ['right', faAlignRight],
          ] as const).map(([align, icon]) => (
            <Button
              key={align}
              isIconOnly
              variant={layer.align === align ? 'secondary' : undefined}
              onPress={() => onChange({ ...layer, align })}
              aria-label={align === 'left' ? 'Align left' : align === 'right' ? 'Align right' : 'Align center'}
              render={(props) => <button {...props} title={align === 'left' ? 'Align left' : align === 'right' ? 'Align right' : 'Align center'} />}
            >
              {align !== 'left' ? <ButtonGroup.Separator /> : null}
              <FontAwesomeIcon icon={icon} />
            </Button>
          ))}
        </ButtonGroup>
        <Button isIconOnly size="sm" variant="ghost" className="text-danger" onPress={onDelete} aria-label={t('deleteText')} render={(props) => <button {...props} title={t('deleteText')} />}>
          <FontAwesomeIcon icon={faTrash} />
        </Button>
      </div>
    </div>
  );
  return (
    <SstvInspectorOverlay
      placement={placement}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      shouldCloseOnInteractOutside={shouldCloseOnInteractOutside}
      ariaLabel={t('text')}
      sheetBodyClassName="max-h-[70dvh]"
    >
      {content}
    </SstvInspectorOverlay>
  );
}

import React, { useEffect, useState } from 'react';
import { ColorPicker, ColorService, useColor, type IColor } from 'react-color-palette';
import { Button, Popover } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPalette } from '@fortawesome/free-solid-svg-icons';
import 'react-color-palette/css';
import { useTranslation } from 'react-i18next';

interface InteractiveColorPickerProps {
  value: string;
  onChange: (color: string) => void;
  disabled?: boolean;
  label?: React.ReactNode;
  buttonClassName?: string;
  hideAlpha?: boolean;
}

export const InteractiveColorPicker: React.FC<InteractiveColorPickerProps> = ({
  value,
  onChange,
  disabled = false,
  label,
  buttonClassName = '',
  hideAlpha = false,
}) => {
  const { t } = useTranslation('common');
  const [color, setColor] = useColor(value);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    setColor(ColorService.convert('hex', value));
  }, [setColor, value]);

  const handleColorChange = (newColor: IColor) => {
    setColor(newColor);
    onChange(newColor.hex);
  };

  return (
    <Popover
      isOpen={isOpen}
      onOpenChange={setIsOpen}
    >
      <Button
        variant="tertiary"
        isDisabled={disabled}
        className={`h-8 px-3 ${buttonClassName}`}
      >
        <div
          className="w-4 h-4 shrink-0 rounded-sm border border-border-secondary"
          style={{ backgroundColor: value }}
        />
        <span className="truncate text-xs text-foreground">{label ?? t('colorPicker.selectColor')}</span>
        <FontAwesomeIcon icon={faPalette} className="text-muted text-xs" />
      </Button>
      <Popover.Content placement="bottom start" className="min-w-0">
        <Popover.Dialog className="flex flex-col gap-3 p-4">
          <div className="text-sm font-medium text-foreground">
            {label ?? t('colorPicker.selectColor')}
          </div>
          <div
            className="react-color-palette-container"
            style={{
              '--rcp-bg': 'white',
              '--rcp-border': '#e4e4e7',
              '--rcp-input-border': '#d4d4d8',
              '--rcp-input-label': '#71717a',
            } as React.CSSProperties}
          >
            <ColorPicker
              color={color}
              onChange={handleColorChange}
              height={160}
              hideAlpha={hideAlpha}
              hideInput={['rgb', 'hsv']} // 只显示HEX输入
            />
          </div>
          <div className="flex justify-between items-center">
            <div className="text-xs text-muted">
              {t('colorPicker.currentColor', { value })}
            </div>
            <Button
              size="sm"
              variant="primary"
              onPress={() => setIsOpen(false)}
            >
              {t('common:button.confirm')}
            </Button>
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}; 

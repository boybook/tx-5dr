import React, { useEffect, useState } from 'react';
import { ColorPicker, ColorService, useColor, type IColor } from 'react-color-palette';
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  Button,
} from '@heroui/react';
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
      placement="bottom-start"
      className="min-w-0"
    >
      <PopoverTrigger>
        <Button
          variant="flat"
          isDisabled={disabled}
          className={`h-8 bg-default-100 px-3 hover:bg-default-200 ${buttonClassName}`}
          startContent={
            <div
              className="w-4 h-4 rounded-sm border border-default-300"
              style={{ backgroundColor: value }}
            />
          }
          endContent={
            <FontAwesomeIcon icon={faPalette} className="text-default-500 text-xs" />
          }
        >
          <span className="truncate text-xs text-default-700">{label ?? t('colorPicker.selectColor')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-4">
        <div className="flex flex-col gap-3">
          <div className="text-sm font-medium text-default-900">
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
            <div className="text-xs text-default-500">
              {t('colorPicker.currentColor', { value })}
            </div>
            <Button
              size="sm"
              color="primary"
              onPress={() => setIsOpen(false)}
            >
              {t('common:button.confirm')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}; 

import React from 'react';
import { Button, Description, Dropdown, Label, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faSun, faMoon, faCircleHalfStroke } from '@fortawesome/free-solid-svg-icons';
import { useTheme, ThemeMode } from '../../hooks/useTheme';
import { useTranslation } from 'react-i18next';

interface ThemeToggleProps {
  variant?: 'button' | 'dropdown';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const ThemeToggle: React.FC<ThemeToggleProps> = ({
  variant = 'dropdown',
  size = 'md',
  className = ''
}) => {
  const { t } = useTranslation('common');
  const { theme, themeMode, setThemeMode, toggleTheme } = useTheme();

  const getThemeIcon = (mode: ThemeMode) => {
    const iconSize = size === 'sm' ? 'text-sm' : size === 'lg' ? 'text-lg' : 'text-base';
    
    switch (mode) {
      case 'light':
        return <FontAwesomeIcon icon={faSun} className={`${iconSize} text-muted/75`} />;
      case 'dark':
        return <FontAwesomeIcon icon={faMoon} className={`${iconSize} text-muted/75`} />;
      case 'system':
        return <FontAwesomeIcon icon={faCircleHalfStroke} className={`${iconSize} text-muted/75`} />;
    }
  };

  const _getThemeLabel = (mode: ThemeMode) => {
    switch (mode) {
      case 'light':
        return t('theme.light');
      case 'dark':
        return t('theme.dark');
      case 'system':
        return t('theme.system');
    }
  };

  if (variant === 'button') {
    return (
      <Tooltip delay={300}>
        <Button
          isIconOnly
          variant="ghost"
          size={size}
          className={className}
          onPress={toggleTheme}
          aria-label={t('theme.toggle')}
        >
          {theme === 'dark' ? 
            <FontAwesomeIcon icon={faSun} className="text-muted/75" /> : 
            <FontAwesomeIcon icon={faMoon} className="text-muted/75" />
          }
        </Button>
        <Tooltip.Content>{theme === 'dark' ? t('theme.switchToLight') : t('theme.switchToDark')}</Tooltip.Content>
      </Tooltip>
    );
  }

  return (
    <Dropdown>
      <Button
        isIconOnly
        variant="ghost"
        size={size}
        className={className}
        aria-label={t('theme.select')}
      >
        {getThemeIcon(themeMode)}
      </Button>
      <Dropdown.Popover>
        <Dropdown.Menu
          aria-label={t('theme.select')}
          selectedKeys={[themeMode]}
          selectionMode="single"
          onSelectionChange={(keys) => {
            if (keys === 'all') return;
            const selectedKey = Array.from(keys)[0] as ThemeMode | undefined;
            if (selectedKey) {
              setThemeMode(selectedKey);
            }
          }}
        >
          <Dropdown.Item id="light" textValue={t('theme.light')}>
            <FontAwesomeIcon icon={faSun} className="w-4 shrink-0 text-sm text-muted/75" />
            <div className="flex flex-col">
              <Label>{t('theme.light')}</Label>
              <Description>{t('theme.lightDesc')}</Description>
            </div>
            <Dropdown.ItemIndicator />
          </Dropdown.Item>
          <Dropdown.Item id="dark" textValue={t('theme.dark')}>
            <FontAwesomeIcon icon={faMoon} className="w-4 shrink-0 text-sm text-muted/75" />
            <div className="flex flex-col">
              <Label>{t('theme.dark')}</Label>
              <Description>{t('theme.darkDesc')}</Description>
            </div>
            <Dropdown.ItemIndicator />
          </Dropdown.Item>
          <Dropdown.Item id="system" textValue={t('theme.system')}>
            <FontAwesomeIcon icon={faCircleHalfStroke} className="w-4 shrink-0 text-sm text-muted/75" />
            <div className="flex flex-col">
              <Label>{t('theme.system')}</Label>
              <Description>{t('theme.systemDesc')}</Description>
            </div>
            <Dropdown.ItemIndicator />
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}; 
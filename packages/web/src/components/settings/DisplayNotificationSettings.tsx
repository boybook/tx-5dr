import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Chip, InputGroup, ListBox, Select, Switch, TextField, Tooltip } from '@heroui/react';
import { useLanguage, type LanguageMode } from '../../hooks/useLanguage';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faRotateLeft, faPalette } from '@fortawesome/free-solid-svg-icons';
import { InteractiveColorPicker } from './InteractiveColorPicker';
import { ClientNotificationSettings } from './ClientNotificationSettings';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import {
  type DisplayNotificationSettings as DisplaySettings,
  type FrameTableCycleBackgrounds,
  HighlightType,
  getHighlightTypeLabels,
  getHighlightTypeDescriptions,
  PRESET_COLORS,
  TX_POWER_SMOOTHING_STRENGTHS,
  isTxPowerSmoothingStrength,
  getOrderedHighlightTypes,
  getDisplayNotificationSettings,
  getDefaultDisplayNotificationSettings,
  saveDisplayNotificationSettings,
  isDefaultSettings,
  isValidColor,
  isMessageTextHighlightColor,
  type MessageTextHighlightType,
} from '../../utils/displayNotificationSettings';
import { useSettingsDraft } from './settingsDraft';

/** `children` adds sections after the display ones, e.g. the desktop app's options. */
export const DisplayNotificationSettings: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { t } = useTranslation();
  const { languageMode, setLanguageMode } = useLanguage();
  const highlightTypeLabels = useMemo(() => getHighlightTypeLabels(t), [t]);
  const highlightTypeDescriptions = useMemo(() => getHighlightTypeDescriptions(t), [t]);
  const orderedHighlightTypes = useMemo(() => getOrderedHighlightTypes(), []);
  const [settings, setSettings] = useState<DisplaySettings>(getDisplayNotificationSettings());
  const [originalSettings, setOriginalSettings] = useState<DisplaySettings>(settings);

  useSettingsDraft({
    isDirty: JSON.stringify(settings) !== JSON.stringify(originalSettings),
    save: async () => {
      saveDisplayNotificationSettings(settings);
      setOriginalSettings({ ...settings });
    },
    discard: () => setSettings(originalSettings),
  });

  // 更新全局开关
  const handleGlobalToggle = (enabled: boolean) => {
    setSettings((prev: DisplaySettings) => ({ ...prev, enabled }));
  };

  // 更新高亮类型的开关
  const handleHighlightToggle = (type: HighlightType, enabled: boolean) => {
    setSettings((prev: DisplaySettings) => ({
      ...prev,
      highlights: {
        ...prev.highlights,
        [type]: {
          ...prev.highlights[type],
          enabled,
        },
      },
    }));
  };

  // 更新高亮类型的颜色
  const handleColorChange = (type: HighlightType, color: string) => {
    if (!isValidColor(color)) return;
    
    setSettings((prev: DisplaySettings) => ({
      ...prev,
      highlights: {
        ...prev.highlights,
        [type]: {
          ...prev.highlights[type],
          color,
        },
      },
    }));
  };

  const handleFrameTableCycleBackgroundChange = (
    theme: keyof FrameTableCycleBackgrounds,
    cycle: keyof FrameTableCycleBackgrounds['light'],
    color: string,
  ) => {
    if (!isValidColor(color)) return;

    setSettings((prev: DisplaySettings) => ({
      ...prev,
      frameTableCycleBackgrounds: {
        ...prev.frameTableCycleBackgrounds,
        [theme]: {
          ...prev.frameTableCycleBackgrounds[theme],
          [cycle]: color,
        },
      },
    }));
  };

  const handleFrameTableGroupHeaderToggle = (frameTableGroupHeaderEnabled: boolean) => {
    setSettings((prev: DisplaySettings) => ({
      ...prev,
      frameTableGroupHeaderEnabled,
    }));
  };

  // 重置为默认设置
  const handleReset = () => {
    const defaultSettings = getDefaultDisplayNotificationSettings();
    setSettings(defaultSettings);
  };

  const renderColorPickerControls = (
    currentColor: string,
    onColorChange: (color: string) => void,
    options: { showPresets?: boolean; hideAlpha?: boolean } = {},
  ) => {
    const showPresets = options.showPresets ?? true;

    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <div
            className="h-8 w-8 shrink-0 rounded-xl border border-separator"
            style={{ backgroundColor: currentColor }}
          />
          <TextField
            fullWidth
            value={currentColor}
            onChange={onColorChange}
            className="flex-1"
            aria-label={t('common:colorPicker.selectColor')}
          >
            <InputGroup>
              <InputGroup.Prefix>
                <FontAwesomeIcon icon={faPalette} className="text-muted/75" />
              </InputGroup.Prefix>
              <InputGroup.Input placeholder="#000000" />
            </InputGroup>
          </TextField>
          <InteractiveColorPicker
            value={currentColor}
            onChange={onColorChange}
            hideAlpha={options.hideAlpha}
          />
        </div>

        {showPresets && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">{t('settings:display.presetColors')}</span>
            {PRESET_COLORS.map((color) => (
              <Tooltip key={color} delay={300}>
                <Button
                  isIconOnly
                  variant="ghost"
                  aria-label={color}
                  className={`h-5 w-5 min-w-5 rounded-sm border-2 p-0 transition-transform hover:scale-110 ${
                    currentColor === color ? 'border-border-tertiary' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: color }}
                  onPress={() => onColorChange(color)}
                />
                <Tooltip.Content>{color}</Tooltip.Content>
              </Tooltip>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderHighlightRow = (type: HighlightType) => {
    const config = settings.highlights[type];
    const isEnabled = settings.enabled && config.enabled;

    return (
      <SettingsRow
        key={type}
        label={(
          <span className="flex items-center gap-2">
            <span
              className="h-3 w-3 shrink-0 rounded-xs"
              style={{ backgroundColor: isEnabled ? config.color : '#d4d4d8', opacity: isEnabled ? 1 : 0.5 }}
            />
            {highlightTypeLabels[type]}
          </span>
        )}
        description={highlightTypeDescriptions[type]}
        control={(
          <Switch
            isSelected={config.enabled}
            onChange={(enabled) => handleHighlightToggle(type, enabled)}
            isDisabled={!settings.enabled}
            aria-label={highlightTypeLabels[type]}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        )}
      >
        {isEnabled
          ? renderColorPickerControls(config.color, (color) => handleColorChange(type, color))
          : undefined}
      </SettingsRow>
    );
  };

  const renderFrameTablePreview = (theme: keyof FrameTableCycleBackgrounds) => {
    const colors = settings.frameTableCycleBackgrounds[theme];
    const previewRows = [
      { cycle: 'even' as const, time: '00:00', message: 'CQ TEST PM95', color: colors.even },
      { cycle: 'odd' as const, time: '00:15', message: 'TEST K1ABC -10', color: colors.odd },
    ];

    return (
      <div
        className={`flex flex-col gap-1 rounded-xl border p-2 ${theme === 'dark' ? 'border-zinc-700 bg-zinc-950 text-zinc-100' : 'border-zinc-200 bg-white text-zinc-900'}`}
      >
        {previewRows.map((row) => (
          <div
            key={row.cycle}
            className="grid grid-cols-[56px_44px_1fr] items-center gap-2 rounded-sm px-3 py-1.5 font-mono text-xs"
            style={{ backgroundColor: row.color }}
          >
            <span>{row.time}</span>
            <span className="text-right">{row.cycle === 'even' ? '0' : '1'}</span>
            <span>{row.message}</span>
          </div>
        ))}
      </div>
    );
  };

  const renderFrameTableThemeRow = (theme: keyof FrameTableCycleBackgrounds) => (
    <SettingsRow
      label={theme === 'light' ? t('settings:display.frameTable.lightTheme') : t('settings:display.frameTable.darkTheme')}
      description={t('settings:display.frameTable.themeDescription')}
    >
      <div className="flex flex-col gap-3">
        {renderFrameTablePreview(theme)}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {(['even', 'odd'] as const).map((cycle) => (
            <div key={cycle} className="flex flex-col gap-1.5">
              <span className="text-xs text-muted">
                {cycle === 'even' ? t('settings:display.frameTable.evenCycle') : t('settings:display.frameTable.oddCycle')}
              </span>
              {renderColorPickerControls(
                settings.frameTableCycleBackgrounds[theme][cycle],
                (color) => handleFrameTableCycleBackgroundChange(theme, cycle, color),
                { showPresets: false },
              )}
            </div>
          ))}
        </div>
      </div>
    </SettingsRow>
  );

  const enabledHighlightTypes = orderedHighlightTypes.filter((type) => settings.highlights[type].enabled);

  return (
    <SettingsPage
      title={t('settings:display.title')}
      description={t('settings:display.pageDescription')}
    >
      <SettingsSection title={t('settings:display.sectionGeneral')}>
        <SettingsRow
          label={t('settings:language.label')}
          control={(
            <Select
              fullWidth
              className="w-40"
              aria-label={t('settings:language.label')}
              value={languageMode}
              onChange={(key) => {
                if (key != null) setLanguageMode(key as LanguageMode);
              }}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {(['system', 'zh', 'en', 'ja'] as const).map((mode) => (
                    <ListBox.Item key={mode} id={mode} textValue={t(`settings:language.${mode}`)}>
                      {t(`settings:language.${mode}`)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />
        <SettingsRow
          label={t('settings:display.txPowerSmoothing')}
          description={t('settings:display.txPowerSmoothingDesc')}
          control={(
            <Switch
              aria-label={t('settings:display.txPowerSmoothing')}
              isSelected={settings.txPowerSmoothing}
              onChange={(txPowerSmoothing) => setSettings(prev => ({ ...prev, txPowerSmoothing }))}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
        <SettingsRow
          label={t('settings:display.txPowerStrength.label')}
          description={t('settings:display.txPowerStrength.description')}
          control={(
            <Select
              fullWidth
              className="w-40"
              aria-label={t('settings:display.txPowerStrength.label')}
              isDisabled={!settings.txPowerSmoothing}
              value={settings.txPowerSmoothingStrength}
              onChange={(key) => {
                if (isTxPowerSmoothingStrength(key)) {
                  setSettings(prev => ({ ...prev, txPowerSmoothingStrength: key }));
                }
              }}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {TX_POWER_SMOOTHING_STRENGTHS.map(strength => (
                    <ListBox.Item key={strength} id={strength} textValue={t(`settings:display.txPowerStrength.${strength}`)}>
                      {t(`settings:display.txPowerStrength.${strength}`)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />
      </SettingsSection>

      <SettingsSection title={t('settings:clientNotifications.title')}>
        <SettingsBlock>
          <ClientNotificationSettings />
        </SettingsBlock>
      </SettingsSection>

      <SettingsSection
        title={t('settings:display.highlightSection')}
        description={t('settings:display.description')}
      >
        <SettingsRow
          label={t('settings:display.enableHighlight')}
          description={t('settings:display.enableHighlightDesc')}
          control={(
            <Switch
              isSelected={settings.enabled}
              onChange={handleGlobalToggle}
              aria-label={t('settings:display.enableHighlight')}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
        <SettingsRow
          label={t('settings:display.cqTag')}
          description={t('settings:display.cqTagDesc')}
          control={(
            <Switch
              size="sm"
              isSelected={settings.cqTagEnabled}
              isDisabled={!settings.enabled}
              onChange={(cqTagEnabled) => setSettings(prev => ({ ...prev, cqTagEnabled }))}
              aria-label={t('settings:display.cqTag')}
            >
              <Switch.Content><Switch.Control><Switch.Thumb /></Switch.Control></Switch.Content>
            </Switch>
          )}
        />
        {orderedHighlightTypes.map((type) => renderHighlightRow(type))}
        {settings.enabled && enabledHighlightTypes.length > 0 && (
          <SettingsRow label={t('settings:display.preview')}>
            <div className="flex flex-col gap-2">
              {enabledHighlightTypes.map((type) => {
                const config = settings.highlights[type];
                return (
                  <div key={type} className="flex items-center gap-3">
                    <div className="h-5 w-1 rounded-sm" style={{ backgroundColor: config.color }} />
                    <span className="text-sm">
                      {t('settings:highlight.exampleFT8')} - {highlightTypeLabels[type]}
                    </span>
                    <Chip
                      size="sm"
                      variant="tertiary"
                      className="border"
                      style={{ backgroundColor: `${config.color}20`, color: config.color, borderColor: config.color }}
                    >
                      <Chip.Label>{highlightTypeLabels[type]}</Chip.Label>
                    </Chip>
                  </div>
                );
              })}
            </div>
          </SettingsRow>
        )}
      </SettingsSection>

      <SettingsSection
        title={t('settings:display.textHighlight.title')}
        description={t('settings:display.textHighlight.description')}
      >
        {(['cq', ...orderedHighlightTypes] as MessageTextHighlightType[]).map(type => {
          const config = settings.messageTextHighlights[type];
          const label = type === 'cq' ? t('settings:highlight.cq') : highlightTypeLabels[type];
          const description = type === 'cq'
            ? t('settings:display.textHighlight.cqDesc')
            : highlightTypeDescriptions[type];
          const update = (patch: Partial<typeof config>) => setSettings(prev => ({
            ...prev,
            messageTextHighlights: {
              ...prev.messageTextHighlights,
              [type]: { ...prev.messageTextHighlights[type], ...patch },
            },
          }));
          return (
            <SettingsRow
              key={type}
              label={label}
              description={description}
              control={(
                <Switch
                  size="sm"
                  isSelected={config.enabled}
                  onChange={enabled => update({ enabled })}
                  aria-label={t('settings:display.textHighlight.switchLabel', { type: label })}
                >
                  <Switch.Content><Switch.Control><Switch.Thumb /></Switch.Control></Switch.Content>
                </Switch>
              )}
            >
              {config.enabled && (
                <div className="flex flex-col gap-2">
                  <span className="font-mono text-xs font-semibold" style={{ color: config.color }}>
                    {type === 'cq' ? 'CQ JA1AAA PM95' : 'K1ABC JA1AAA -10'}
                  </span>
                  {renderColorPickerControls(config.color, color => {
                    if (isMessageTextHighlightColor(color)) update({ color });
                  }, { hideAlpha: true })}
                </div>
              )}
            </SettingsRow>
          );
        })}
      </SettingsSection>

      <SettingsSection
        title={t('settings:display.frameTable.title')}
        description={t('settings:display.frameTable.description')}
      >
        <SettingsRow
          label={t('settings:display.frameTable.groupHeader')}
          description={t('settings:display.frameTable.groupHeaderDesc')}
          control={(
            <Switch
              isSelected={settings.frameTableGroupHeaderEnabled}
              onChange={handleFrameTableGroupHeaderToggle}
              aria-label={t('settings:display.frameTable.groupHeader')}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
        {renderFrameTableThemeRow('light')}
        {renderFrameTableThemeRow('dark')}
      </SettingsSection>

      {children}

      <div>
        <Button
          size="sm"
          variant="tertiary"
          onPress={handleReset}
          isDisabled={isDefaultSettings(settings)}
        >
          <FontAwesomeIcon icon={faRotateLeft} />
          {t('settings:display.resetToDefault')}
        </Button>
      </div>
    </SettingsPage>
  );
};

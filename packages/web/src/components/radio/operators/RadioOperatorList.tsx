import * as React from 'react';
import { Alert, Button } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus } from '@fortawesome/free-solid-svg-icons';
import { useOperators, useConnection } from '../../../store/radioStore';
import { useRadioModeState } from '../../../store/radio/hooks';
import { useAuth, useHasMinRole } from '../../../store/authStore';
import { UserRole } from '@tx5dr/contracts';
import { RadioOperator } from './RadioOperator';
import { useTranslation } from 'react-i18next';
import {
  deriveSameCallsignStandardFrequencyWarning,
  deriveMultiStreamStandardFrequencyRestriction,
  formatSameCallsignWarningCallsigns,
} from '../../../utils/standardDigitalFrequencyWarning';
import { usePluginSnapshot } from '../../../hooks/usePluginSnapshot';
import { usePluginPanelMeta } from '../../../hooks/usePluginPanelMeta';
import {
  resolveOperatorPluginPageActions,
  type OperatorPluginPageActionEntry,
} from './OperatorPluginPageActions';
import { formatFrequencyMHz } from '../../../utils/frequencyMHz';

interface RadioOperatorListProps {
  onCreateOperator?: () => void; // 创建操作员的回调
}

const EMPTY_PLUGIN_PAGE_ACTIONS: OperatorPluginPageActionEntry[] = [];

export const RadioOperatorList: React.FC<RadioOperatorListProps> = ({ onCreateOperator }) => {
  const { t } = useTranslation('radio');
  const { operators } = useOperators();
  const connection = useConnection();
  const { currentMode, currentRadioFrequency } = useRadioModeState();
  const { state: authState } = useAuth();
  const pluginSnapshot = usePluginSnapshot();
  const getPluginPanelMeta = usePluginPanelMeta(pluginSnapshot.panelMeta);
  const canAccessOperator = useHasMinRole(UserRole.OPERATOR);
  const canAccessAdmin = useHasMinRole(UserRole.ADMIN);
  const pluginPageActionsByOperator = React.useMemo(() => Object.fromEntries(
    operators.map((operator) => [
      operator.id,
      resolveOperatorPluginPageActions({
        snapshot: pluginSnapshot,
        getMeta: getPluginPanelMeta,
        operatorId: operator.id,
        canAccessOperator,
        canAccessAdmin,
      }),
    ]),
  ), [
    canAccessAdmin,
    canAccessOperator,
    getPluginPanelMeta,
    operators,
    pluginSnapshot,
  ]);
  const standardFrequencyWarning = React.useMemo(
    () => deriveSameCallsignStandardFrequencyWarning(
      operators,
      currentMode?.name,
      currentRadioFrequency,
    ),
    [operators, currentMode?.name, currentRadioFrequency],
  );
  const standardFrequencyWarningCallsigns = standardFrequencyWarning
    ? formatSameCallsignWarningCallsigns(standardFrequencyWarning.groups)
    : '';
  const multiStreamRestriction = React.useMemo(
    () => deriveMultiStreamStandardFrequencyRestriction(
      operators,
      currentMode?.name,
      currentRadioFrequency,
    ),
    [operators, currentMode?.name, currentRadioFrequency],
  );

  // 连接后请求操作员列表
  React.useEffect(() => {
    /* console.log('🔍 [RadioOperatorList] 连接状态检查:', {
      isConnected: connection.state.isConnected,
      hasRadioService: !!connection.state.radioService,
      operatorCount: radio.state.operators.length
    }); */
    
    if (connection.state.isReady && connection.state.radioService) {
      // console.log('🔗 [RadioOperatorList] 连接成功，延迟500ms后请求操作员列表');
      // 延迟一下确保WebSocket完全就绪
      const timer = setTimeout(() => {
        // console.log('📤 [RadioOperatorList] 正在请求操作员列表...');
        connection.state.radioService?.getOperators();
      }, 500);
      
      return () => clearTimeout(timer);
    }
  }, [connection.state.isReady, connection.state.radioService]);

  if (operators.length === 0) {
    return (
      <div className="flex items-center justify-center">
        <div className="text-center w-full">
          {connection.state.isConnected ? (
            // 优先判断角色权限，再判断客户端偏好设置
            authState.role === 'viewer' || authState.isPublicViewer ? (
              // 仅查看权限
              <div className="cursor-default select-none">
                <div className="text-xs text-muted/75">{t('operator.viewOnly')}</div>
              </div>
            ) : authState.role === 'admin' || authState.role === 'operator' ? (
              // 有操作权限，显示创建按钮
              <Button
                onPress={onCreateOperator}
                variant="outline"
                size="md"
                className="h-auto w-full border-2 border-dashed border-border-secondary hover:border-border-tertiary bg-transparent hover:bg-surface text-muted py-3"
              >
                <FontAwesomeIcon icon={faPlus} className="mr-2" />
                {t('operator.createFirst')}
              </Button>
            ) : (
              // 其他情况（不应发生）
              <div className="cursor-default select-none">
                <div className="text-xs text-muted/75">{t('operator.none')}</div>
              </div>
            )
          ) : (
            // 未连接时的提示
            <div className="cursor-default select-none">
              <div className="text-muted">{t('operator.connectFirst')}</div>
              <div className="text-xs text-muted/75 mt-2">
                {t('operator.connectStatus', { connected: connection.state.isConnected ? t('connection.connected') : t('connection.disconnected'), service: connection.state.radioService ? t('operator.initialized') : t('operator.notInitialized') })}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {multiStreamRestriction && (
        <Alert status="warning" className="text-xs">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('operator.standardFrequencyMultiStreamTitle')}</Alert.Title>
            <Alert.Description>
              {t('operator.standardFrequencyMultiStreamDesc', {
                mode: multiStreamRestriction.modeName,
                frequency: formatFrequencyMHz(multiStreamRestriction.standardFrequency),
              })}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {standardFrequencyWarning && (
        <Alert status="warning" className="text-xs">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('operator.standardFrequencyMultiTxTitle')}</Alert.Title>
            <Alert.Description>
              {t('operator.standardFrequencyMultiTxDesc', {
                callsigns: standardFrequencyWarningCallsigns,
              })}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {operators.map((operator) => (
        <RadioOperator
          key={operator.id}
          operatorStatus={operator}
          pluginStatuses={pluginSnapshot.plugins}
          pluginPageActions={pluginPageActionsByOperator[operator.id] ?? EMPTY_PLUGIN_PAGE_ACTIONS}
        />
      ))}
    </div>
  );
}; 

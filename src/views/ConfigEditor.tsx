import React from 'react';
import { DataSourcePluginOptionsEditorProps } from '@grafana/data';
import { isFeatureEnabled } from 'featureFlags';
import { CHConfig, CHSecureConfig } from 'types/config';
import { ConfigEditor as ConfigEditorV1 } from './CHConfigEditor';
import { ConfigEditor as ConfigEditorV2 } from './config-v2/CHConfigEditor';

export type ConfigEditorProps = DataSourcePluginOptionsEditorProps<CHConfig, CHSecureConfig>;

export const ConfigEditor: React.FC<ConfigEditorProps> = (props) =>
  isFeatureEnabled('newClickhouseConfigPageDesign') ? <ConfigEditorV2 {...props} /> : <ConfigEditorV1 {...props} />;

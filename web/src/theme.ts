import { theme, type ThemeConfig } from 'antd';

export const brand = '#4F46E5';

export function buildTheme(mode: 'light' | 'dark'): ThemeConfig {
  return {
    algorithm: mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: brand,
      colorInfo: '#1677FF',
      colorSuccess: '#52C41A',
      colorWarning: '#FAAD14',
      colorError: '#FF4D4F',
      borderRadius: 12,
      fontSize: 14,
      fontFamily:
        "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif"
    },
    components: {
      Layout: {
        siderBg: 'transparent',
        headerBg: 'transparent',
        bodyBg: 'transparent'
      },
      Menu: {
        itemBorderRadius: 10,
        itemMarginBlock: 4,
        itemSelectedBg: mode === 'dark' ? 'rgba(99,102,241,0.30)' : 'rgba(79,70,229,0.13)',
        itemSelectedColor: mode === 'dark' ? '#c7c4ff' : brand
      },
      Card: {
        borderRadiusLG: 16
      },
      Button: {
        controlHeight: 36
      },
      Table: {
        headerBg: mode === 'dark' ? '#1b1b34' : '#f8f8fd'
      }
    }
  };
}

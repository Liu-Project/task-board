import { useEffect, useState } from 'react';
import { Alert, App, Button, Modal, Space, Tag, Typography, Upload } from 'antd';
import { DownloadOutlined, InboxOutlined, UploadOutlined } from '@ant-design/icons';
import { api } from '../api';
import type { TaskImportResult } from '../types';
import { downloadBlob } from '../download';

export function TaskImportModal({
  open,
  onClose,
  onSuccess
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { message } = App.useApp();
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState<TaskImportResult | null>(null);

  useEffect(() => {
    if (!open) {
      setFile(null);
      setResult(null);
      setImporting(false);
      setDownloading(false);
    }
  }, [open]);

  const beforeUpload = (upload: File) => {
    setFile(upload);
    return false;
  };

  const downloadTemplate = async () => {
    setDownloading(true);
    try {
      const blob = await api.exportTasks(true);
      downloadBlob(blob, '任务导入模板.xlsx');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  const startImport = async () => {
    if (!file) {
      message.warning('请先选择 Excel 文件');
      return;
    }
    setImporting(true);
    try {
      const data = await api.importTasks(file);
      setResult(data);
      onSuccess();
      message.success(`导入完成：新增 ${data.addedTasks} 个任务、${data.addedStages} 个阶段`);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const footer = result
    ? [
        <Button key="template" icon={<DownloadOutlined />} onClick={downloadTemplate} loading={downloading}>
          下载模板
        </Button>,
        <Button key="done" type="primary" onClick={onClose}>
          完成
        </Button>
      ]
    : [
        <Button key="template" icon={<DownloadOutlined />} onClick={downloadTemplate} loading={downloading}>
          下载模板
        </Button>,
        <Button key="cancel" onClick={onClose} disabled={importing}>
          取消
        </Button>,
        <Button
          key="import"
          type="primary"
          icon={<UploadOutlined />}
          onClick={startImport}
          loading={importing}
          disabled={!file}
        >
          开始导入
        </Button>
      ];

  return (
    <Modal
      open={open}
      title="导入任务（Excel）"
      onCancel={onClose}
      footer={footer}
      width={720}
      maskClosable={!importing}
      closable={!importing}
    >
      {result ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="success"
            showIcon
            message={`导入完成：新增 ${result.addedTasks} 个任务、${result.addedStages} 个阶段`}
          />
          {result.unmatchedOwners.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message="以下负责人未匹配到任务看板用户，已保留在任务备注中"
              description={
                <Space wrap size={[4, 4]}>
                  {result.unmatchedOwners.map((name) => (
                    <Tag key={name} color="orange">
                      {name}
                    </Tag>
                  ))}
                </Space>
              }
            />
          )}
          {result.warnings.length > 0 && (
            <Alert
              type="info"
              showIcon
              message={`导入提示（${result.warnings.length} 条）`}
              description={
                <div className="import-message-list">
                  {result.warnings.map((warning, index) => (
                    <div key={`${warning}-${index}`}>{warning}</div>
                  ))}
                </div>
              }
            />
          )}
          {result.skipped.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message={`跳过 ${result.skipped.length} 行`}
              description={
                <div className="import-message-list">
                  {result.skipped.map((row, index) => (
                    <div key={`${row.row}-${index}`}>
                      第 {row.row} 行「{row.task}」：{row.reason}
                    </div>
                  ))}
                </div>
              }
            />
          )}
        </Space>
      ) : (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Upload.Dragger
            accept=".xlsx,.xls"
            maxCount={1}
            beforeUpload={beforeUpload}
            showUploadList={false}
            disabled={importing}
          >
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">点击或拖拽 Excel 文件到此处</p>
            <p className="ant-upload-hint">
              支持 .xlsx/.xls，列格式：ID、WBS、任务、开始日期、结束日期、工期、进度、负责人、备注
            </p>
          </Upload.Dragger>
          {file && (
            <Typography.Text type="secondary">
              已选择：{file.name}（{(file.size / 1024).toFixed(1)} KB）
            </Typography.Text>
          )}
          <Alert
            type="info"
            showIcon
            message="导入规则"
            description={
              <div className="import-message-list">
                <div>· WBS 顶层行创建为任务，其下层级按 WBS 顺序创建为该任务的阶段。</div>
                <div>· 结束日期沿用甘特图排他语义：导入后的截止日为结束日期前一天 18:00。</div>
                <div>· 进度 0% → 待处理，1~99% → 进行中，100% → 已完成；任务进度由阶段进度按工期加权汇总。</div>
                <div>· 负责人按显示名/登录名匹配现有用户，未匹配的姓名保留在任务备注中。</div>
              </div>
            }
          />
        </Space>
      )}
    </Modal>
  );
}

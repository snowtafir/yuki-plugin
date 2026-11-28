import React from 'react';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import { Picture, Puppeteer, ComponentCreateOptionsType } from 'jsxp';
import { YukiPuppeteerRender, ScreenshotOptions } from '@src/utils/puppeteer.render';
import { _paths } from '@src/utils/paths';
import * as ReactPages from '@src/components/index';

// 定义 Image 类，继承自 Picture 类
class Image extends Picture {
  private puppeteerInstance: Puppeteer;
  private yukiPuppeteerRender: YukiPuppeteerRender;

  /**
   * 构造函数，整合截图方法
   * @param launchOptions Puppeteer 启动选项，可选。父类有默认的设置。
   */
  constructor() {
    const launchOptions = {
      args: ['--disable-gpu', '--disable-setuid-sandbox', '--no-first-run', '--no-sandbox', '--no-zygote']
    };
    super(launchOptions, 'puppeteer');
    this.puppeteerInstance = new Puppeteer(launchOptions);
    this.yukiPuppeteerRender = new YukiPuppeteerRender(this.puppeteerInstance);
  }

  /**
   * 实例方法，用于执行实际的渲染和截图操作
   * @param uid 唯一标识符
   * @param page 组件名称
   * @param props 传入的组件参数
   * @param ComponentCreateOptions 组件创建选项
   * @param ScreenshotOptions 截图选项
   * @returns {false | {img: buffer[]}}
   */
  async _renderPage<T = any>(
    uid: number | string,
    page: string,
    props: T = {} as T,
    ScreenshotOptions?: ScreenshotOptions,
    ComponentCreateOptions?: ComponentCreateOptionsType
  ): Promise<false | { img: Buffer[] }> {
    // 根据组件名称获取对应的 React 组件element
    const Page = ReactPages[page];
    const html = ComponentCreateOptions
      ? await this.component.compile(ComponentCreateOptions)
      : await this.component.compile({ component: <Page {...props} /> });
    const htmlDir = path.join(_paths.botTempPath, 'html', 'yuki-plugin', page);
    const htmlPath = path.join(htmlDir, `${uid}.html`);
    await mkdir(htmlDir, { recursive: true });
    await writeFile(htmlPath, html, 'utf8');
    return this.yukiPuppeteerRender.yukiScreenshot(htmlPath, ScreenshotOptions);
  }
}

// 存储单例实例
let instance: Image;

// 存储任务队列
const queue: Array<{
  uid: number | string;
  page: string;
  props: any;
  ScreenshotOptions?: ScreenshotOptions;
  ComponentCreateOptions?: ComponentCreateOptionsType;
  resolve: (value: false | { img: Buffer[] }) => void;
  reject: (reason?: any) => void;
}> = [];

// 标记当前是否有任务正在处理
let isProcessing = false;

/**
 * 处理队列中的任务
 */
const processQueue = async () => {
  // 如果队列为空，设置 isProcessing 为 false 并返回
  if (queue.length === 0) {
    isProcessing = false;
    return;
  }

  // 设置 isProcessing 为 true，表示有任务正在处理
  isProcessing = true;
  // 从队列中取出第一个任务
  const { uid, page, props, ScreenshotOptions, ComponentCreateOptions, resolve, reject } = queue.shift()!;

  try {
    // 调用实例方法 renderPage 执行任务
    const img = await instance._renderPage(uid, page, props, ScreenshotOptions, ComponentCreateOptions);
    // 任务成功完成，调用 resolve 回调函数
    resolve(img);
  } catch (error) {
    // 任务失败，打印错误信息并调用 reject 回调函数
    console.error(error);
    reject(false);
  }

  // 处理下一个任务
  processQueue();
};

/**
 * 渲染列队中的任务
 * @param uid 唯一标识符
 * @param page 组件名称
 * @param props 传入的组件参数
 * @param ComponentCreateOptions 组件创建选项
 * @param ScreenshotOptions 截图选项
 * @returns {false | {img: buffer[]}}
 */
const renderPage = async <T = any,>(
  uid: number | string,
  page: string,
  props: T = {} as T,
  ScreenshotOptions?: ScreenshotOptions,
  ComponentCreateOptions?: ComponentCreateOptionsType
): Promise<false | { img: Buffer[] }> => {
  if (!instance) {
    instance = new Image();
  }
  return new Promise((resolve, reject) => {
    // 将任务添加到队列中
    queue.push({ uid, page, props, ScreenshotOptions, ComponentCreateOptions, resolve, reject });
    // 如果没有任务正在处理，则开始处理队列
    if (!isProcessing) {
      processQueue();
    }
  });
};

// 导出 renderPage 方法，用于生成图片
export { renderPage };

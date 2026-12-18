import { FT8Message, FT8MessageFoxRR73, FT8MessageType, getFourCharacterGrid } from '@tx5dr/contracts';
import { isUndecodedCallsignPlaceholder as isUndecodedPlaceholder } from '../callsign/callsign.js';

// 基础呼号正则表达式（更宽松的匹配）
const MAX_CALLSIGN_TOKEN_LENGTH = 12;
const BASE_CALLSIGN_REGEX = /^[A-Z0-9]{1,12}$/;

// 完整呼号正则表达式（包括前缀和后缀）
const FULL_CALLSIGN_REGEX = /^[A-Z0-9]{1,12}(\/[A-Z0-9]{1,12})*$/;

// 网格定位正则表达式（4位或6位）
const GRID_REGEX = /^[A-R]{2}[0-9]{2}([A-X]{2})?$/;

// 信号报告正则表达式
const REPORT_REGEX = /^[+-]?\d{1,2}$/;

// FT8消息解析器类
export class FT8MessageParser {
  
  /**
   * 判断是否为 WSJT-X 部分解码的"未解码呼号"占位符（`<...>` / `...`）。
   */
  static isUndecodedCallsignPlaceholder(callsign: string): boolean {
    return isUndecodedPlaceholder(callsign);
  }

  /**
   * 判断原始消息文本中是否包含"未解码呼号"占位符（`<...>` 或独立 `...` token）。
   * 用于在构造 ParsedFT8Message 时计算 isPartialDecode 标志。
   */
  static rawContainsUndecodedCallsign(raw: string): boolean {
    return /<\.\.\.>/.test(raw) || /(^|\s)\.\.\.(\s|$)/.test(raw);
  }

  /**
   * 解析报文中已可靠解码的发送者呼号。
   *
   * 普通报文直接使用结构化解析结果。部分解码报文仅支持目标呼号为
   * `<...>`/`...`、发送者呼号完整可用的标准双呼号格式；其他未知报文
   * 不会通过扫描 token 猜测发送者。该身份可用于被动展示或操作员显式
   * 选择，但部分解码报文本身仍不得驱动自动回复或 QSO 协议状态。
   */
  static parseDecodedSender(raw: string): { callsign: string; grid?: string; parsed: FT8Message } | undefined {
    const parsed = this.parseMessage(raw);
    if ('senderCallsign' in parsed
        && typeof parsed.senderCallsign === 'string'
        && !this.isUndecodedCallsignPlaceholder(parsed.senderCallsign)) {
      const grid = parsed.type === FT8MessageType.CQ || parsed.type === FT8MessageType.CALL
        ? parsed.grid : undefined;
      return { callsign: parsed.senderCallsign, grid, parsed };
    }

    const parts = raw.trim().toUpperCase().split(/\s+/);
    if (parts.length < 2 || parts.length > 3) {
      return undefined;
    }

    const [targetToken, senderToken, suffixToken] = parts;
    const senderCallsign = senderToken ? this.cleanCallsign(senderToken) : '';
    if (!this.isUndecodedCallsignPlaceholder(targetToken)
        || !senderToken
        || this.isUndecodedCallsignPlaceholder(senderToken)
        || !this.isValidCallsign(senderToken)
        || !/\d/.test(senderCallsign)) {
      return undefined;
    }

    if (suffixToken && !this.isValidPartialDirectedSuffix(suffixToken)) {
      return undefined;
    }

    // 部分报文只确认发送者身份，不从后缀推断网格或协议状态。
    return { callsign: senderCallsign, parsed };
  }

  static parseDecodedSenderCallsign(raw: string): string | undefined {
    return this.parseDecodedSender(raw)?.callsign;
  }

  /**
   * 判断是否为标准呼号
   *
   * 根据 FT8 协议的 28-bit 编码规则：
   * 1. 找到最后一个（或唯一的）数字，将其对齐到第 3 位
   * 2. 数字前最多 2 个字符
   * 3. 数字后最多 3 个字符
   * 4. 数字后的字符必须都是字母（第 4-6 位只允许字母或空格）
   *
   * 示例：
   * - ✅ Z33Z → Z 3 3 Z _ _ (位置: 1字母, 2数字, 3数字, 4字母)
   * - ✅ 4U1ITU → 4 U 1 I T U (位置: 1数字, 2字母, 3数字, 4-6字母)
   * - ✅ BA1ABC → _ B A 1 A B C (位置: 1空格, 2字母, 3数字, 4-6字母)
   * - ❌ Z3Z3Z → Z 3 Z 3 Z (最后数字后有 2 个字符，但倒数第二个是数字)
   */
  static isStandardCallsign(callsign: string): boolean {
    // 移除可能存在的 <>
    let cleanCallsign = callsign.replace(/[<>]/g, '');

    // 检查后缀：FT8 Type 1/2 仅支持 /R (Type 1 标志位) 与 /P (Type 2)，
    // 其余后缀（/M /MM /AM /QRP /1 等）均属非标准呼号，必须用 <...> 包裹走 Type 4。
    // 对齐上游 WSJT-X stdCall 的 (\/R|\/P)? 规则。
    const slashIndex = cleanCallsign.indexOf('/');
    if (slashIndex !== -1) {
      const suffix = cleanCallsign.substring(slashIndex + 1);
      // 标准后缀只能是 P 或 R
      if (!/^[PR]$/.test(suffix)) {
        return false; // 非标准后缀，需走 Type 4
      }
      cleanCallsign = cleanCallsign.substring(0, slashIndex);
    }

    // 基本格式检查：2-6位，只包含字母和数字
    if (!/^[A-Z0-9]{2,6}$/.test(cleanCallsign)) {
      return false;
    }

    // 找到最后一个数字的位置（FT8 对齐规则）
    const lastDigitIndex = cleanCallsign.search(/\d(?=\D*$)/);
    if (lastDigitIndex === -1) {
      return false;
    }

    // 计算对齐后的位置
    const beforeDigit = lastDigitIndex; // 数字前的字符数
    const afterDigit = cleanCallsign.length - lastDigitIndex - 1; // 数字后的字符数

    // 检查对齐规则：数字前最多 2 个字符，数字后最多 3 个字符
    if (beforeDigit > 2 || afterDigit > 3) {
      return false;
    }

    // 检查数字后的字符必须都是字母（FT8 协议第 4-6 位不允许数字）
    const suffixAfterDigit = cleanCallsign.slice(lastDigitIndex + 1);
    if (suffixAfterDigit && !/^[A-Z]+$/.test(suffixAfterDigit)) {
      return false;
    }

    return true;
  }

  private static canSendCQGrid(callsign: string): boolean {
    const cleanCallsign = callsign.replace(/[<>]/g, '').toUpperCase();
    // Match WSJT-X stdCall CQ-grid eligibility: base standard call plus optional /P or /R.
    return /^([A-Z]{0,2}|[A-Z][0-9]|[0-9][A-Z])([0-9][A-Z]{0,3})(\/[PR])?$/.test(cleanCallsign);
  }

  /**
   * 判断是否需要使用 <> 包裹呼号
   * 规则：
   * 1. 如果消息中包含网格或数字讯报，且有两个呼号，则非标准呼号需要用 <> 包裹
   * 2. 如果消息中只有一个呼号，且是非标准呼号，则需要用 <> 包裹
   */
  private static shouldWrapCallsign(callsign: string, message: FT8Message): boolean {
    // 如果是标准呼号，不需要包裹
    if (this.isStandardCallsign(callsign)) {
      return false;
    }

    // 根据消息类型判断是否需要包裹
    switch (message.type) {
      case FT8MessageType.CQ:
        return false;

      case FT8MessageType.CALL:
      case FT8MessageType.SIGNAL_REPORT:
      case FT8MessageType.ROGER_REPORT:
      case FT8MessageType.RRR:
      case FT8MessageType.SEVENTY_THREE:
      case FT8MessageType.FOX_RR73:
        // 双呼号 QSO 消息中，非标准呼号一律用 <...> 包裹走 Type 4；
        // 无论是否带 grid/report（实测 wsjtx-lib 对裸 nonstandard 会丢后缀，
        // 且无 grid/report 的 <A/X> B 形态也能正确编码）
        return true;

      default:
        return false;
    }
  }

  /**
   * 清理呼号，移除可能存在的尖括号
   * 尖括号只是FT8协议的格式标记，不应成为呼号数据的一部分
   */
  private static cleanCallsign(callsign: string): string {
    if (callsign.startsWith('<') && callsign.endsWith('>')) {
      return callsign.slice(1, -1);
    }
    return callsign;
  }

  /**
   * 解析FT8消息字符串
   * @param message 原始消息字符串
   * @returns 解析后的FT8消息对象
   */
  static parseMessage(message: string): FT8Message {
    const trimmedMessage = message.trim().toUpperCase();
    const parts = trimmedMessage.split(/\s+/);

    // 检查 Fox/Hound DXpedition 模式消息（含 "RR73;" 分隔符，优先匹配）
    if (this.isFoxRR73Message(trimmedMessage)) {
      return this.parseFoxRR73Message(trimmedMessage);
    }

    // 检查CQ消息
    if (this.isCQMessage(parts)) {
      return this.parseCQMessage(parts, message);
    }

    // 检查73消息（优先于信号报告，避免73被误识别为报告）
    if (this.is73Message(parts)) {
      return this.parse73Message(parts, message);
    }

    // 检查信号报告消息（优先于响应消息，因为格式更具体）
    if (this.isSignalReportMessage(parts)) {
      return this.parseSignalReportMessage(parts, message);
    }

    // 检查确认消息（RRR/RR73，优先于响应消息）
    if (this.isConfirmationMessage(parts)) {
      return this.parseConfirmationMessage(parts, message);
    }

    // 检查响应消息（最后检查，因为格式最宽泛）
    if (this.isResponseMessage(parts)) {
      return this.parseResponseMessage(parts, message);
    }

    // 如果都不匹配，返回未知类型
    return {
      type: FT8MessageType.UNKNOWN
    };
  }

  /**
   * 检查是否为 Fox/Hound DXpedition 模式消息
   * 特征：包含 "RR73;" 分隔符
   * 格式：HOUND1 RR73; HOUND2 <FOXHASH>
   */
  private static isFoxRR73Message(raw: string): boolean {
    return /\bRR73;\s+\S/.test(raw);
  }

  /**
   * 解析 Fox/Hound DXpedition 模式消息
   * 格式：HOUND1 RR73; HOUND2 [<FOXHASH>] [SNR]
   * 例如：BD7LMA RR73; BG5BNW <4G0G> +04
   *       JA0OAV RR73; JG1MPG <4>
   */
  private static parseFoxRR73Message(raw: string): FT8Message {
    const match = raw.match(/^(\S+)\s+RR73;\s+(\S+)(?:\s+(<[^>\s]+>?))?(?:\s+([+-]\d{1,2}))?$/);
    if (!match) {
      return { type: FT8MessageType.UNKNOWN };
    }

    const [, completedToken, nextToken, hashToken, snrToken] = match;

    if (!completedToken || !nextToken) {
      return { type: FT8MessageType.UNKNOWN };
    }

    if (!this.isValidCallsign(completedToken) || !this.isValidCallsign(nextToken)) {
      return { type: FT8MessageType.UNKNOWN };
    }

    const foxRR73Result: FT8MessageFoxRR73 = {
      type: FT8MessageType.FOX_RR73,
      completedCallsign: this.cleanCallsign(completedToken),
      nextCallsign: this.cleanCallsign(nextToken),
    };

    if (hashToken) {
      // 去掉尖括号，保留内部值（如 "<4>" → "4"，"<...>" → "..."）
      foxRR73Result.foxHash = hashToken.replace(/^</, '').replace(/>$/, '');
      const senderCallsign = this.extractFoxSenderCallsign(foxRR73Result.foxHash);
      if (senderCallsign) {
        foxRR73Result.senderCallsign = senderCallsign;
      }
    }

    if (snrToken) {
      foxRR73Result.snrForNext = parseInt(snrToken, 10);
    }

    return foxRR73Result;
  }

  /**
   * 检查是否为CQ消息
   */
  private static isCQMessage(parts: string[]): boolean {
    return parts[0] === 'CQ' && parts.length >= 2;
  }

  /**
   * 解析CQ消息
   * 格式: CQ [MODIFIER] CALLSIGN [GRID]
   * 说明:
   * - MODIFIER 可能是定向 CQ 修饰词（DX/NA/EU/AS/AF/OC/SA/JA/BG 等）
   * - 也可能是 WSJT-X 的回呼令牌（如 290）
   * - 当前 schema 仍复用 `flag` 字段承载该 token
   */
  private static parseCQMessage(parts: string[], _rawMessage: string): FT8Message {
    let callsignIndex = 1;
    let flag: string | undefined;

    const candidateModifier = parts[1];
    const candidateCallsign = parts[2];
    const isModifierToken = (token: string) => /^[A-Z0-9]{1,5}$/.test(token);

    // 支持 CQ 后单个修饰词/回呼令牌：
    // - CQ EU BG2LNA PN42
    // - CQ JA JA1ABC PM95
    // - CQ 290 K1ABC FN42
    if (
      candidateModifier
      && candidateCallsign
      && isModifierToken(candidateModifier)
      && !this.isValidCallsign(candidateModifier)
      && this.isValidCallsign(candidateCallsign)
    ) {
      flag = candidateModifier;
      callsignIndex = 2;
    }

    if (parts.length <= callsignIndex) {
      return {
        type: FT8MessageType.UNKNOWN
      };
    }

    const callsign = parts[callsignIndex];
    if (!callsign || !this.isValidCallsign(callsign)) {
      return {
        type: FT8MessageType.UNKNOWN
      };
    }

    const result: FT8Message = {
      type: FT8MessageType.CQ,
      senderCallsign: this.cleanCallsign(callsign),
    };

    if (flag) {
      result.flag = flag;
    }

    // 检查是否有网格定位
    if (parts.length > callsignIndex + 1) {
      const grid = parts[callsignIndex + 1];
      if (grid && this.isValidGrid(grid)) {
        result.grid = grid;
      }
    }

    return result;
  }

  /**
   * 检查是否为响应消息
   */
  private static isResponseMessage(parts: string[]): boolean {
    return parts.length >= 2 && 
           this.isValidCallsign(parts[0]) && 
           this.isValidCallsign(parts[1]);
  }

  /**
   * 解析响应消息
   * 格式: CALLSIGN1 CALLSIGN2 [GRID]
   */
  private static parseResponseMessage(parts: string[], _rawMessage: string): FT8Message {
    const targetCallsign = parts[0];
    const senderCallsign = parts[1];

    if (!targetCallsign || !senderCallsign) {
      return {
        type: FT8MessageType.UNKNOWN
      };
    }

    const result: FT8Message = {
      type: FT8MessageType.CALL,
      senderCallsign: this.cleanCallsign(senderCallsign),
      targetCallsign: this.cleanCallsign(targetCallsign),
    };

    // 检查是否有网格定位
    if (parts.length > 2) {
      const grid = parts[2];
      if (grid && this.isValidGrid(grid)) {
        result.grid = grid;
      }
    }

    return result;
  }

  /**
   * 检查是否为信号报告消息
   */
  private static isSignalReportMessage(parts: string[]): boolean {
    return parts.length >= 3 && 
           this.isValidCallsign(parts[0]) && 
           this.isValidCallsign(parts[1]) && 
           parts[2] !== undefined &&
           this.isValidReport(parts[2]);
  }

  /**
   * 解析信号报告消息
   * 格式: CALLSIGN1 CALLSIGN2 REPORT
   */
  private static parseSignalReportMessage(parts: string[], _rawMessage: string): FT8Message {
    const targetCallsign = parts[0];
    const senderCallsign = parts[1];
    const report = parts[2];

    if (!targetCallsign || !senderCallsign || !report) {
      return {
        type: FT8MessageType.UNKNOWN
      };
    }

    return {
      type: FT8MessageType.SIGNAL_REPORT,
      senderCallsign: this.cleanCallsign(senderCallsign),
      targetCallsign: this.cleanCallsign(targetCallsign),
      report: parseInt(report, 10),
    };
  }

  /**
   * 检查是否为确认消息
   */
  private static isConfirmationMessage(parts: string[]): boolean {
    if (parts.length < 3) return false;
    const lastPart = parts[parts.length - 1];
    // 新增对R-xx的识别
    return (
      lastPart === 'RRR' || lastPart === 'RR73' || /^R[+-]?\d{1,2}$/.test(lastPart)
    ) &&
      this.isValidCallsign(parts[0]) &&
      this.isValidCallsign(parts[1]);
  }

  /**
   * 解析确认消息
   * 格式: CALLSIGN1 CALLSIGN2 RRR / RR73 / R-01 / R+05
   */
  private static parseConfirmationMessage(parts: string[], _rawMessage: string): FT8Message {
    const targetCallsign = parts[0];
    const senderCallsign = parts[1];
    const lastPart = parts[parts.length - 1];
    if (!targetCallsign || !senderCallsign) {
      return {
        type: FT8MessageType.UNKNOWN
      };
    }
    if (lastPart === 'RR73') {
      return {
        type: FT8MessageType.RRR,
        senderCallsign: this.cleanCallsign(senderCallsign),
        targetCallsign: this.cleanCallsign(targetCallsign),
      };
    } else if (lastPart === 'RRR') {
      return {
        type: FT8MessageType.RRR,
        senderCallsign: this.cleanCallsign(senderCallsign),
        targetCallsign: this.cleanCallsign(targetCallsign),
      };
    } else if (/^R[+-]?\d{1,2}$/.test(lastPart)) {
      // R-01, R+05等，解析为ROGER_REPORT
      return {
        type: FT8MessageType.ROGER_REPORT,
        senderCallsign: this.cleanCallsign(senderCallsign),
        targetCallsign: this.cleanCallsign(targetCallsign),
        report: parseInt(lastPart.slice(1), 10)
      };
    }
    return {
      type: FT8MessageType.UNKNOWN
    };
  }

  /**
   * 检查是否为73消息
   */
  private static is73Message(parts: string[]): boolean {
    return parts.length >= 3 && 
           this.isValidCallsign(parts[0]) && 
           this.isValidCallsign(parts[1]) && 
           parts[2] === '73';
  }

  /**
   * 解析73消息
   * 格式: CALLSIGN1 CALLSIGN2 73
   */
  private static parse73Message(parts: string[], _rawMessage: string): FT8Message {
    const targetCallsign = parts[0];
    const senderCallsign = parts[1];

    if (!targetCallsign || !senderCallsign) {
      return {
        type: FT8MessageType.UNKNOWN
      };
    }

    return {
      type: FT8MessageType.SEVENTY_THREE,
      senderCallsign: this.cleanCallsign(senderCallsign),
      targetCallsign: this.cleanCallsign(targetCallsign),
    };
  }

  /**
   * 验证呼号格式
   */
  private static isValidCallsign(callsign: string): boolean {
    if (!callsign) return false;
    
    // 如果是<...>格式，支持特殊情况
    if (callsign.startsWith('<') && callsign.endsWith('>')) {
      const innerCallsign = callsign.slice(1, -1);
      // `<...>` 是 WSJT-X 部分解码的"未解码呼号"占位符，不是合法呼号。
      // 含占位符的消息应解析为 UNKNOWN，绝不产生 senderCallsign='...' 被下游当真实呼号。
      if (innerCallsign === '...') {
        return false;
      }
      // 其他尖括号包裹的呼号（如 Fox 哈希 <4G0G>）需要符合基本格式
      return innerCallsign.length > 0 && FULL_CALLSIGN_REGEX.test(innerCallsign);
    }
    
    // 检查是否包含/
    if (callsign.includes('/')) {
      return this.isValidCallsignWithSlash(callsign);
    }
    
    // 基本呼号格式检查
    return this.isBasicValidCallsign(callsign);
  }

  /**
   * 验证带有斜杠的呼号格式
   * 支持前缀/基础呼号 和 基础呼号/后缀 两种格式
   */
  private static isValidCallsignWithSlash(callsign: string): boolean {
    const parts = callsign.split('/');
    if (parts.length !== 2) return false;
    
    const [part1, part2] = parts;
    
    // 检查每个部分都不为空且符合基本格式
    if (!part1 || !part2 || !BASE_CALLSIGN_REGEX.test(part1) || !BASE_CALLSIGN_REGEX.test(part2)) {
      return false;
    }
    
    // 情况1：前缀/基础呼号（如 OY/K4LT）
    // 前缀通常是1-3个字符，基础呼号包含数字
    if (part1.length <= 3 && /\d/.test(part2)) {
      return true;
    }
    
    // 情况2：基础呼号/后缀（如 JA1ABC/1）
    // 基础呼号包含数字，后缀通常是1个字符或数字
    if (/\d/.test(part1) && part2.length <= 3) {
      return true;
    }
    
    // 情况3：基础呼号/移动标识（如 JA1ABC/MM）
    // 基础呼号包含数字，后缀是移动标识
    if (/\d/.test(part1) && /^(P|M|MM|AM|QRP|[0-9])$/.test(part2)) {
      return true;
    }
    
    return false;
  }

  /**
   * 从 Fox/Hound RR73 报文里的尖括号 token 提取真实 Fox 呼号。
   * 当 token 只是短哈希（如 "4"）时返回 undefined。
   */
  private static extractFoxSenderCallsign(token: string | undefined): string | undefined {
    if (!token) {
      return undefined;
    }

    const cleanedToken = this.cleanCallsign(token);
    if (this.isBasicValidCallsign(cleanedToken) || this.isValidCallsignWithSlash(cleanedToken)) {
      return cleanedToken;
    }

    return undefined;
  }

  /**
   * 验证基础呼号格式
   * 支持更广泛的呼号格式
   */
  private static isBasicValidCallsign(callsign: string): boolean {
    // 基本长度检查
    if (callsign.length < 3 || callsign.length > MAX_CALLSIGN_TOKEN_LENGTH) return false;

    // 必须包含至少一个数字
    if (!/\d/.test(callsign)) return false;

    // 只能包含字母和数字
    if (!/^[A-Z0-9]+$/.test(callsign)) return false;

    // 数字不能在结尾(但允许在开头,如韩国的6K5SPI、6L等)
    if (/\d$/.test(callsign)) return false;

    return true;
  }

  /**
   * 验证网格定位格式
   */
  private static isValidGrid(grid: string): boolean {
    return GRID_REGEX.test(grid);
  }

  /**
   * 验证信号报告格式
   */
  private static isValidReport(report: string): boolean {
    return REPORT_REGEX.test(report);
  }

  private static isValidPartialDirectedSuffix(token: string): boolean {
    return this.isValidGrid(token)
      || this.isValidReport(token)
      || /^R[+-]\d{1,2}$/.test(token)
      || token === 'RRR'
      || token === 'RR73'
      || token === '73';
  }

  /**
   * 生成标准FT8消息
   * @param type 消息类型
   * @param params 消息参数，包括我方呼号、目标呼号、网格、报告等
   * @returns 生成的消息字符串
   */
  static generateMessage(message: FT8Message): string {
    // 包装呼号（如果需要）
    const wrapCallsign = (callsign: string) => {
      if (this.shouldWrapCallsign(callsign, message)) {
        return `<${callsign}>`;
      }
      return callsign;
    };
    const ft8Grid = 'grid' in message ? getFourCharacterGrid(message.grid) : undefined;

    switch (message.type) {
      case FT8MessageType.CQ:
        if (message.flag && ft8Grid && this.canSendCQGrid(message.senderCallsign)) {
          return `CQ ${message.flag} ${wrapCallsign(message.senderCallsign)} ${ft8Grid}`;
        } else if (message.flag) {
          return `CQ ${message.flag} ${wrapCallsign(message.senderCallsign)}`;
        } else if (ft8Grid && this.canSendCQGrid(message.senderCallsign)) {
          return `CQ ${wrapCallsign(message.senderCallsign)} ${ft8Grid}`;
        } else {
          return `CQ ${wrapCallsign(message.senderCallsign)}`;
        }
      case FT8MessageType.CALL:
        if (ft8Grid) {
          return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)} ${ft8Grid}`;
        } else {
          return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)}`;
        }
      case FT8MessageType.SIGNAL_REPORT:
        if (message.report !== undefined) {
          return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)} ${this.generateSignalReport(message.report)}`;
        } else {
          return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)}`;
        }
      case FT8MessageType.ROGER_REPORT:
        if (message.report !== undefined) {
          return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)} R${this.generateSignalReport(message.report)}`;
        } else {
          return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)} R`;
        }
      case FT8MessageType.RRR:
        return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)} RR73`;
      case FT8MessageType.SEVENTY_THREE:
        return `${wrapCallsign(message.targetCallsign)} ${wrapCallsign(message.senderCallsign)} 73`;
      default:
        return '';
    }
  }

  /**
   * 根据SNR值生成标准的FT8信号报告字符串。
   * @param snr 信号噪声比 (dB)。
   * @returns 格式化的信号报告字符串 (例如, "-15", "+05")。
   */
  static generateSignalReport(snr: number): string {
    if (!Number.isFinite(snr)) throw new Error('Signal report requires a finite SNR');
    // FT8/FT4 encode reports in the inclusive range -50 through +49 dB.
    const roundedSnr = Math.max(-50, Math.min(49, Math.round(snr)));
    const absSnr = Math.abs(roundedSnr);
    // 格式化为两位数,添加正负号
    return `${roundedSnr < 0 ? '-' : '+'}${absSnr.toString().padStart(2, '0')}`;
  }
}

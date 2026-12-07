import {getUiText} from '@/i18n/server';

import {useUiText} from '@/i18n/text';
import Link from 'next/link';import {Button} from '@/components/ui/button';import {SectionHeading} from '@/features/courses/common';
export async function generateMetadata(){const uiText=await getUiText();return {title:uiText('隐私说明 · 速刷')};}
export default function PrivacyPage(){
 const uiText = useUiText();
return <main className="v2-page v2-privacy"><SectionHeading title={uiText("隐私说明")} description={uiText("了解你的学习数据如何使用，以及如何导出和删除。")}/>
 <section><h2>{uiText("保存哪些信息")}</h2><p>{uiText("为提供学习功能，速刷保存你提交的课程、课件、录音、笔记、题目、作答、闪卡、复习进度、批注和学习对话。登录时处理账号和会话信息；提交反馈时保存反馈内容及你自愿填写的联系方式。运行与使用统计用于维护服务和改进体验。")}</p></section>
 <section><h2>{uiText("语言与访问地区")}</h2><p>{uiText("我们保存你选择的界面语言和学习内容语言，并根据可信访问识别最近的国家或地区，用于服务运营。此标注不代表国籍或长期居住地；无法识别时保留未知或最近有效记录，不为此功能新增完整 IP 留存。地区识别使用本地 DB-IP 数据库，不向第三方实时查询。")}</p></section>
 <section><h2>{uiText("访问来源")}</h2><p>{uiText("为了解用户如何找到速刷，我们在可识别时按账号记录访问渠道类别（如知乎、贴吧），不保存来源页面的完整网址或搜索内容；浏览器选择不跟踪时不采集该渠道。")}</p></section>
 <section><h2>{uiText("游客身份与本机缓存")}</h2><p>{uiText("游客身份通过当前浏览器的身份凭据关联服务器上的学习记录，并不代表资料只保存在本机。清除浏览器身份凭据可能使你无法再访问未认领的数据。笔记草稿、未上传录音、批注及待同步作答还可能保存在浏览器本地，用于断网恢复。")}</p></section>
 <section><h2>{uiText("AI 与文件处理")}</h2><p>{uiText("执行资料解析、语音识别、出题、总结或答疑时，完成该功能所需的内容会发送给配置的相关服务提供方处理。生成结果可能有误，请结合原始资料核对。不要上传你无权提供的个人信息或机密资料。")}</p></section>
 <section><h2>{uiText("导出自己的学习数据")}</h2><p>{uiText("你可以下载 Word、Markdown 笔记或包含学习记录的 ZIP 数据包。导出不包含原始课件、音视频、认证信息或尚未同步的本地草稿；导出清单会说明范围及缺失项目。下载需要验证当前身份，生成的导出文件保留 24 小时后清理。")}</p></section>
 <section><h2>{uiText("归档与删除")}</h2><p>{uiText("归档只改变课程的展示位置，可以恢复。删除课程或清空学习数据不可撤销：系统先停止访问和相关学习任务，再清理在线记录及专属文件。仍有其他使用者的共享内容会保留，仅移除你的关联和个人学习记录。")}</p><p>{uiText("删除失败时会显示未完成，并允许重试。清空学习数据不会注销登录账号，也不清除认证信息、反馈及必要的非学习类运营记录。已下载到你设备上的文件需要你自行删除。")}</p></section>
 <section><h2>{uiText("保存与清理的边界")}</h2><p>{uiText("在线数据、浏览器缓存和备份的清理方式不同。当前设备联网后会根据处理结果清理关联缓存；其他设备需重新连接，离线设备中的副本不会被远程立即抹除。备份中的副本也不等于在线数据的即时删除，不能承诺立即清除所有备份。如需核实保留范围或处理异常，请提交数据反馈。")}</p></section>
 <div className="v2-actions"><Button asChild><Link href="/account/data">{uiText("导出学习数据")}</Link></Button><Button variant="outline" asChild><Link href="/feedback?category=data">{uiText("数据问题反馈")}</Link></Button><Button variant="ghost" asChild><Link href="/account">{uiText("返回账号")}</Link></Button></div>
 </main>;}

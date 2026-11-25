import { Tasks } from "@/components/retouch/tasks";
export default function Retouch() {
  return (
    <>
      <div className="page-title">
        <div>
          <h1>修图任务</h1>
          <p>管理已提交照片的修图进度与内部备注。</p>
        </div>
      </div>
      <Tasks />
    </>
  );
}

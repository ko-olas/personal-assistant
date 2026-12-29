import { useBackToClose } from '../lib/platform';

export interface Question {
  title: string;
  text: string;
  /** 앞에 둔 것이 추천 선택지 */
  choices: { value: string; label: string }[];
  /** 고른 값. 취소하면 null */
  answer: (value: string | null) => void;
}

/** 앱: 확인·취소만으로 부족할 때 쓰는 질문 창 */
export default function AskDialog({ title, text, choices, answer }: Question) {
  useBackToClose(() => answer(null));
  return (
    <div className="modal-backdrop">
      <div className="modal" role="alertdialog" aria-label={title}>
        <h2>{title}</h2>
        <p className="ask-text">{text}</p>
        {choices.map((c, i) => (
          <button key={c.value} className={i === 0 ? 'primary' : ''} onClick={() => answer(c.value)}>{c.label}</button>
        ))}
        <button onClick={() => answer(null)}>취소</button>
      </div>
    </div>
  );
}

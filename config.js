// 수다방 설정
// 이 값들은 공개돼도 괜찮아요. 테이블이 잠겨 있어서 이 키만으로는 아무것도 읽거나 쓸 수 없고,
// 멤버 "열쇠"가 있어야만 대화방에 들어올 수 있어요.
// ⚠️ sb_secret_... / service_role 키는 절대 여기에 넣지 마세요!
window.SUDA_CONFIG = {
  SUPABASE_URL: "https://tcyjmiatrktfsjloykec.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_vpP6rqVEXEiAyrrpdN27aA_ExGsIqG3", // 공개용(Publishable) 키
  ROOM: "main",   // 방 이름. 바꾸면 다른 대화방이 돼요.
  TITLE: "수다방",
};

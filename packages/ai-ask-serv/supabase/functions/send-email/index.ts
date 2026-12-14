import { handleEmail } from './handler.ts'

Deno.serve(request => handleEmail(request, {
  secret: Deno.env.get('SEND_EMAIL_HOOK_SECRET'),
  key: Deno.env.get('RESEND_API_KEY'),
  from: Deno.env.get('RESEND_FROM'),
}))

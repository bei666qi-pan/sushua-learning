import {parseModelRoutingConfig,modelRoutingTargets} from './model-routing-config';
import {isFeatureEnabled} from '@/lib/feature-flags';

export async function assertTutorBudgetReadiness(database:{query(sql:string,values:unknown[]):Promise<unknown>},environment:Readonly<Record<string,string|undefined>>){
 if(!isFeatureEnabled('grounded_explanations',environment))return;
 if(!environment.AI_MODEL_ROUTING_JSON?.trim())return;
 const routing=parseModelRoutingConfig(JSON.parse(environment.AI_MODEL_ROUTING_JSON));
 await database.query('SELECT assert_tutor_budget_routing_v1($1::jsonb)',[JSON.stringify(routing)]);
 for(const fallback of modelRoutingTargets(environment).slice(2)){
  await database.query('SELECT assert_tutor_budget_routing_v1($1::jsonb)',[JSON.stringify({primary:routing.primary,fallback})]);
 }
}

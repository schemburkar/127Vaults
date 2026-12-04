// SQLite-backed D1 contract fixture. It contains no production identities.
import {DatabaseSync} from 'node:sqlite';
export class LocalD1 {
 constructor(){this.database=new DatabaseSync(':memory:');}
 withSession(){return this;}
 prepare(sql){const database=this.database;return{sql,args:[],bind(...args){this.args=args;return this},async first(){return database.prepare(sql).get(...this.args)??null},async all(){return{results:database.prepare(sql).all(...this.args)}},async run(){const result=database.prepare(sql).run(...this.args);return{success:true,meta:{changes:Number(result.changes)}}}};}
 async batch(statements){this.database.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());this.database.exec('COMMIT');return results}catch(error){this.database.exec('ROLLBACK');throw error}}
 close(){this.database.close();}
}
